import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Actions } from "./actions.ts";
import { errorText } from "./errors.ts";
import { ATTACH_MAX, type Attachment, type Files, toAttachment, UNUSED_FILE_TTL_MS } from "./files.ts";
import type { Store } from "./store.ts";

const SHARE_ID = /^[0-9a-zA-Z-]{8,64}$/;

type Saved = { id: string; agentId: string; createdAt: string; text: string | null; total: number | null; files: Record<string, string>; sent?: boolean; error?: string };

export type ShareView = { state: "unknown" | "waiting" | "sent" | "failed"; files: Record<string, Attachment>; error?: string };

export function shareId(raw: unknown): string | null {
  return typeof raw === "string" && SHARE_ID.test(raw) ? raw : null;
}

export function sharePart(raw: unknown): number | null {
  const part = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(part) && part >= 0 && part < ATTACH_MAX ? part : null;
}

export class Shares {
  readonly dir: string;
  private readonly deps: { store: Store; files: Files; actions: Actions; clock: () => Date; log: (kind: string, agentId: string | null, detail: object) => void };

  private readonly sending = new Set<Promise<unknown>>();

  constructor(home: string, deps: Shares["deps"]) {
    this.dir = join(home, "shares");
    this.deps = deps;
  }

  view(id: string): ShareView {
    const saved = this.read(id);
    if (!saved) {
      const known = this.deps.actions.frames.seen(id);
      if (!known) return { state: "unknown", files: {} };
      return known.error ? { state: "failed", files: {}, error: known.error } : { state: "sent", files: {} };
    }
    const files: Record<string, Attachment> = {};
    for (const part of Object.keys(saved.files)) {
      const file = this.part(saved, Number(part));
      if (file) files[part] = file;
    }
    if (saved.sent) return { state: "sent", files };
    return saved.error ? { state: "failed", files, error: saved.error } : { state: "waiting", files };
  }

  accepts(id: string, agentId: string): boolean {
    const saved = this.read(id);
    return !saved || saved.agentId === agentId;
  }

  file(id: string, part: number): Attachment | null {
    const saved = this.read(id);
    return saved ? this.part(saved, part) : null;
  }

  addFile(id: string, agentId: string, part: number, file: Attachment): { file: Attachment; share: ShareView } {
    const saved = this.open(id, agentId);
    const known = this.part(saved, part);
    if (known) {
      this.deps.files.remove(file.id);
    } else {
      saved.files[part] = file.id;
      this.write(saved);
    }
    return { file: known ?? file, share: this.settle(id) };
  }

  addMessage(id: string, agentId: string, text: string, total: number): ShareView {
    const saved = this.open(id, agentId);
    if (saved.text === null) {
      saved.text = text;
      saved.total = total;
      this.write(saved);
    }
    return this.settle(id);
  }

  settle(id: string): ShareView {
    const saved = this.read(id);
    if (!saved || saved.sent || saved.error) return this.view(id);
    const { actions, store, log } = this.deps;
    const known = actions.frames.seen(id);
    if (known?.error) return this.finish(saved, known.error);
    if (known && store.messageOfClient(saved.agentId, id)) return this.finish(saved, null);
    if (saved.text === null || saved.total === null) return this.view(id);
    const ids: string[] = [];
    for (let part = 0; part < saved.total; part += 1) {
      const file = this.part(saved, part);
      if (!file) return this.view(id);
      ids.push(file.id);
    }
    if (known) store.deleteClientFrame(id);
    const intake = actions.intake({ t: "send", clientId: id, agentId: saved.agentId, text: saved.text, attachments: ids });
    if (intake.error) {
      log("share-rejected", saved.agentId, { id, error: intake.error });
      return this.finish(saved, intake.error);
    }
    const sending: Promise<unknown> = intake
      .run()
      .catch((error) => log("share-error", saved.agentId, { id, error: errorText(error) }))
      .finally(() => this.sending.delete(sending));
    this.sending.add(sending);
    log("share-sent", saved.agentId, { id, files: ids.length });
    return this.finish(saved, null);
  }

  resume(): void {
    for (const id of this.ids()) {
      try {
        this.settle(id);
      } catch (error) {
        this.deps.log("share-error", null, { id, error: errorText(error) });
      }
    }
  }

  async idle(): Promise<void> {
    await Promise.all(this.sending);
  }

  prune(): void {
    const before = this.deps.clock().getTime() - UNUSED_FILE_TTL_MS;
    for (const id of this.ids()) {
      const saved = this.read(id);
      if (!saved || Date.parse(saved.createdAt) < before) rmSync(this.path(id), { force: true });
    }
  }

  private ids(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).flatMap((name) => (name.endsWith(".json") && shareId(name.slice(0, -5)) ? [name.slice(0, -5)] : []));
  }

  private part(saved: Saved, part: number): Attachment | null {
    const id = saved.files[part];
    const row = id ? this.deps.files.get(id) : null;
    return row ? toAttachment(row) : null;
  }

  private open(id: string, agentId: string): Saved {
    return this.read(id) ?? { id, agentId, createdAt: this.deps.clock().toISOString(), text: null, total: null, files: {} };
  }

  private finish(saved: Saved, error: string | null): ShareView {
    if (error) saved.error = error;
    else saved.sent = true;
    this.write(saved);
    return this.view(saved.id);
  }

  private path(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  private read(id: string): Saved | null {
    try {
      return JSON.parse(readFileSync(this.path(id), "utf8")) as Saved;
    } catch {
      return null;
    }
  }

  private write(saved: Saved): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const next = `${this.path(saved.id)}.next`;
    writeFileSync(next, JSON.stringify(saved), { mode: 0o600 });
    renameSync(next, this.path(saved.id));
  }
}
