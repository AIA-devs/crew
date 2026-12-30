import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type AgentConfig, appAgentFile } from "./config.ts";
import { errorText, UserError } from "./errors.ts";
import { PROJECT_TEXT } from "./texts.ts";

export const TRASH_DIR = ".trash";

export type MovePaths = { from: string; to: string; landed: string | null };
export type FolderSeal = { dev: bigint; ino: bigint };
type Trash = { root: string; shown: string; real: string; seal: FolderSeal | null };
export type TrashLog = (kind: string, detail: { from: string; to: string; error: string; first: string | null }) => void;

export class UnsafeMove extends UserError {
  readonly paths: MovePaths;

  constructor(paths: MovePaths) {
    super(PROJECT_TEXT.unsafeMove, 409);
    this.paths = paths;
  }
}

function plainFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function taken(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function sealOf(path: string): FolderSeal | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return stat.isDirectory() ? { dev: stat.dev, ino: stat.ino } : null;
  } catch {
    return null;
  }
}

export function sameSeal(a: FolderSeal | null, b: FolderSeal | null): boolean {
  return a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;
}

function workingDir(): string | null {
  try {
    return process.cwd();
  } catch {
    return null;
  }
}

function backTo(start: string, home: string, first: unknown, log: TrashLog | null): void {
  try {
    process.chdir(start);
    return;
  } catch (error) {
    try {
      process.chdir(home);
    } catch {}
    try {
      log?.("cwd-restore-failed", { from: start, to: home, error: errorText(error), first: first === null ? null : errorText(first) });
    } catch {}
  }
}

function inTrash<T>(trash: Trash, home: string, log: TrashLog | null, work: () => T): T {
  const start = workingDir();
  if (start === null) throw new UnsafeMove({ from: trash.real, to: trash.real, landed: null });
  try {
    process.chdir(trash.real);
  } catch {
    throw new UnsafeMove({ from: trash.real, to: trash.real, landed: null });
  }
  let first: unknown = null;
  try {
    if (!sameSeal(trash.seal, sealOf("."))) throw new UnsafeMove({ from: trash.real, to: trash.real, landed: workingDir() });
    return work();
  } catch (error) {
    first = error;
    throw error;
  } finally {
    backTo(start, home, first, log);
  }
}

function settle(trash: Trash, seal: FolderSeal | null, at: string, back: string, paths: { from: string; to: string }): void {
  if (sameSeal(trash.seal, sealOf(trash.real)) && real(paths.to) === paths.to && sameSeal(seal, sealOf(at))) return;
  const landed = real(at);
  try {
    renameSync(at, back);
  } catch (error) {
    throw new Error(`${paths.from} was moved to ${landed ?? paths.to} and could not be moved back: ${errorText(error)}`);
  }
  throw new UnsafeMove({ ...paths, landed });
}

export function trashStamp(at: Date): string {
  const iso = at.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
}

export function madeFolderOf(projectsDir: string, definition: AgentConfig): string | null {
  const root = real(projectsDir);
  if (!root || definition.madeFolder !== true || !plainFolder(definition.projectRoot)) return null;
  const folder = real(definition.projectRoot);
  if (!folder || dirname(folder) !== root || basename(folder) === TRASH_DIR) return null;
  return folder;
}

function trashOf(projectsDir: string, make: boolean): Trash {
  const root = real(projectsDir);
  const shown = join(projectsDir, TRASH_DIR);
  if (!root) throw new UserError(PROJECT_TEXT.trashNotPlain(shown), 409);
  const inside = join(root, TRASH_DIR);
  if (make && !taken(inside)) mkdirSync(inside, { mode: 0o700 });
  if (!plainFolder(inside) || !plainFolder(shown) || real(inside) !== inside || real(shown) !== inside) throw new UserError(PROJECT_TEXT.trashNotPlain(shown), 409);
  return { root, shown, real: inside, seal: sealOf(inside) };
}

function rewrite(home: string, id: string, change: (saved: Record<string, unknown>) => Record<string, unknown>): void {
  const file = appAgentFile(home, id);
  const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  writeFileSync(file, `${JSON.stringify(change(saved), null, 2)}\n`);
}

export function toTrash(projectsDir: string, home: string, definition: AgentConfig, name: string, at: Date, log: TrashLog | null = null): string {
  const folder = madeFolderOf(projectsDir, definition);
  if (!folder) throw new UserError(PROJECT_TEXT.notMade(name), 409);
  const trash = trashOf(projectsDir, true);
  const base = `${definition.id}-${trashStamp(at)}`;
  let entry = base;
  for (let n = 2; taken(join(trash.real, entry)); n += 1) entry = `${base}-${n}`;
  const target = join(trash.real, entry);
  const shown = join(trash.shown, entry);
  inTrash(trash, home, log, () => {
    const seal = sealOf(folder);
    renameSync(folder, entry);
    settle(trash, seal, entry, folder, { from: folder, to: target });
    try {
      rewrite(home, definition.id, (saved) => ({ ...saved, removedAt: at.toISOString(), trash: shown }));
    } catch (error) {
      renameSync(entry, folder);
      throw error;
    }
  });
  return shown;
}

export function fromTrash(projectsDir: string, home: string, definition: AgentConfig, name: string, log: TrashLog | null = null): AgentConfig {
  const held = definition.trash;
  if (!held) return definition;
  const trash = trashOf(projectsDir, false);
  const source = join(trash.real, basename(held));
  if (dirname(held) !== trash.shown || !plainFolder(held) || real(held) !== source) throw new UserError(PROJECT_TEXT.notInTrash(name, held), 409);
  const place = definition.projectRoot;
  if (real(dirname(place)) !== trash.root || basename(place) === TRASH_DIR) throw new UserError(PROJECT_TEXT.notMade(name), 409);
  const target = join(trash.root, basename(place));
  if (taken(place) || taken(target)) throw new UserError(PROJECT_TEXT.placeTaken(place), 409);
  const entry = basename(held);
  inTrash(trash, home, log, () => {
    const seal = sealOf(entry);
    renameSync(entry, target);
    settle(trash, seal, target, entry, { from: source, to: target });
    try {
      rewrite(home, definition.id, ({ removedAt: _removedAt, trash: _trash, ...rest }) => rest);
    } catch (error) {
      renameSync(target, entry);
      throw error;
    }
  });
  const { removedAt: _removedAt, trash: _trash, ...restored } = definition;
  return restored;
}
