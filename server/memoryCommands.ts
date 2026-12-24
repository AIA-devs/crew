import { appendFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./errors.ts";
import { MemoryDoc, sameSection } from "./memoryDoc.ts";
import { closedSlugs, EARLIER_DIR, keepEarlier, openSlugs, purgeArchive, readMemory, TASK_BUDGET, writeMemory } from "./memoryFiles.ts";
import { ARCHIVE_FILE, FACTS_SECTION, isForgotten, isRule, likeness, LINE_MAX, MEMORY_FILE, recall, RECENT_FILE, RULES_SECTION, withoutStamp, WORDS_MAX } from "./memoryPass.ts";
import { ownerName } from "./protocol.ts";
import { doubtLines, quoteDoubts, type Spoken } from "./quotes.ts";
import type { Store } from "./store.ts";
import { newestFirst } from "./taskState.ts";

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SIMILAR = 0.6;
const SAME = 0.85;
const SIMILAR_SHOWN = 5;
const DAY_MS = 24 * 60 * 60_000;
const OWN_CHAT_DAYS = 90;
const OTHER_CHATS_DAYS = 14;
const TRIMMED_SHOWN = 30;
const TRIMMED_CHARS = 240;
const TASK_SECTIONS = { state: "State", decision: "Decisions", fact: "Facts" } as const;

export type MemoryCommandsDeps = { store: Store; dir(agentId: string): string; day(): string; stamp(at: string): string; name(agentId: string): string; changed(agentId: string): void };
export type Remember = { rule: boolean; text: string; words: string | null; replace: string | null };
export type Note = { slug: string; kind: keyof typeof TASK_SECTIONS; text: string; words: string | null; replace: string | null };

type Found = { file: string; section: string; text: string };

export function taskTemplate(slug: string): string {
  return `# ${slug}\n\n## State\n\n## Decisions\n\n## Goal\n\n## Facts\n\n## Sub-agent\n`;
}

function clean(text: string, max: number, what: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) throw new UserError(`${what} is empty`);
  if (flat.length > max) throw new UserError(`${what} is ${flat.length} characters; keep it to one line of at most ${max}, or make two lines of it`);
  return flat;
}

const WILL = "(?:(?:also|now|again|still|just|only) )?(?:wants?|wanted|decided|decides|said|says|approved|approves|chose|chooses|picked|rejected|refused|allows?|allowed|confirmed|agreed|agrees|prefers?|ordered|ok|oked|does not want|doesn't want|did not want|will not|won't|asks? (?:for|to|that)|finds|thinks|corrected|cancelled|dropped)";
const NOT_HIS = "(?<!\\b(?:to|for|or|and|from|by|with|on|about|via|told|tell|asks?|asked|asking|waits|waiting|needs|gave|give) )";
const NOT_YET = "(?<!\\b(?:without|after|until|needs|for|before) )";

function ownerLine(owner: string): (text: string) => boolean {
  const name = owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tests = [
    /\(«[^»]+»(?:, \d{4}-\d{2}-\d{2})?\)$/,
    /\bcall\)?: /i,
    new RegExp(`${NOT_HIS}(?<!\\p{L})${name}(?: \\([^)]*\\))?(?: (?:on|\\d)[^:;.]{0,25})?: `, "iu"),
    new RegExp(`${NOT_HIS}(?<!\\p{L})(?:${name}|he) ${WILL}(?!\\p{L})`, "iu"),
    new RegExp(`${NOT_YET}(?<!\\p{L})(?:${name}'s|his) (?:decisions?|words|wish(?:es)?|rules?|choice|yes|no)(?!\\p{L})`, "iu"),
  ];
  return (text) => tests.some((test) => test.test(text));
}

export class MemoryCommands {
  private readonly deps: MemoryCommandsDeps;

  constructor(deps: MemoryCommandsDeps) {
    this.deps = deps;
  }

  private lines(agentId: string): Found[] {
    const dir = this.deps.dir(agentId);
    return [MEMORY_FILE, RECENT_FILE, ...openSlugs(dir).map((slug) => `tasks/${slug}.md`)].flatMap((file) => new MemoryDoc(readMemory(dir, file)).items().map((item) => ({ file, section: item.section, text: item.text })));
  }

  private alike(agentId: string, text: string, except: string[]): Found[] {
    return this.lines(agentId)
      .filter((line) => !except.includes(line.text))
      .map((line) => ({ line, score: likeness(withoutStamp(line.text), withoutStamp(text)) }))
      .filter((item) => item.score >= SIMILAR)
      .sort((a, b) => b.score - a.score)
      .slice(0, SIMILAR_SHOWN)
      .map((item) => item.line);
  }

  private similar(agentId: string, text: string, except: string[]): string[] {
    const found = this.alike(agentId, text, except);
    return found.length > 0 ? ["Lines with similar wording; change or forget the ones this makes wrong:", ...found.map((line) => `- ${line.file}, ${line.section || "-"}: ${line.text}`)] : [];
  }

  private spoken(agentId: string, days: number | null): Spoken[] {
    const { store } = this.deps;
    const since = days === null ? "" : new Date(Date.parse(store.now()) - days * DAY_MS).toISOString();
    return store.ownerWords(agentId, since).map((item) => ({ ...item, agentId }));
  }

  private doubts(agentId: string, words: string | null, decides: boolean): string[] {
    if (words === null) return [];
    const { store, stamp, name } = this.deps;
    const doubts = quoteDoubts(words, decides, this.spoken(agentId, OWN_CHAT_DAYS), () => [...store.otherAgents(agentId).flatMap((other) => this.spoken(other, OTHER_CHATS_DAYS)), ...this.spoken(agentId, null)]);
    if (!doubts) return [];
    const { spoken } = doubts;
    return [
      "Check his words:",
      ...doubtLines(doubts).map((line) => `- ${line}`),
      ...(spoken ? [`He said (${stamp(spoken.at)}${spoken.agentId === agentId ? "" : `, to ${name(spoken.agentId)}`}): «${spoken.text}»`] : []),
      `The line is written as you gave it. If it bends what he meant, correct it in this turn with --replace: his words as he said them, "…" for a part left out.`,
    ];
  }

  private pick(lines: Found[], wanted: string): Found {
    const key = wanted.replace(/^\s*[-*]\s+/, "").replace(/\s+/g, " ").trim();
    if (!key) throw new UserError("the line is empty");
    const exact = lines.filter((line) => line.text === key || withoutStamp(line.text) === withoutStamp(key));
    if (exact.length > 0) return exact[0]!;
    const inside = lines.filter((line) => line.text.toLowerCase().includes(key.toLowerCase()));
    if (inside.length === 1) return inside[0]!;
    const many = inside.length > 1 ? inside : lines.filter((line) => likeness(withoutStamp(line.text), key) >= SIMILAR);
    if (inside.length === 0 && many.length === 0) throw new UserError(`no line says «${key}»`, 404);
    throw new UserError([`which line? Give it word for word:`, ...many.slice(0, SIMILAR_SHOWN).map((line) => `- ${line.file}: ${line.text}`)].join("\n"));
  }

  private archive(agentId: string, line: Found, now: string): void {
    if (isForgotten(line.text, this.deps.store.forgotten(agentId))) return;
    const dir = this.deps.dir(agentId);
    const doc = new MemoryDoc(readMemory(dir, ARCHIVE_FILE) || "# Decisions\n");
    doc.add("", `${this.deps.day()} ${line.file}, ${line.section || "-"}: ${line.text} → ${now}`);
    writeMemory(dir, ARCHIVE_FILE, doc.toString());
  }

  private put(agentId: string, file: string, template: string, section: string, line: string, at: "top" | "end", replace: Found | null): void {
    const dir = this.deps.dir(agentId);
    const doc = new MemoryDoc(readMemory(dir, file) || template);
    if (replace && replace.file === file && sameSection(replace.section, section)) doc.replace(replace.text, line);
    else {
      if (replace && replace.file === file) doc.remove(replace.text);
      doc.add(section, line, at);
    }
    if (replace) this.archive(agentId, replace, line);
    writeMemory(dir, file, doc.toString());
  }

  remember(agentId: string, input: Remember): string {
    const text = clean(input.text, LINE_MAX, "the text");
    const words = input.words === null ? null : clean(input.words.replace(/[«»]/g, ""), WORDS_MAX, "--words");
    if (input.rule && words === null) throw new UserError(`a rule needs his own words: crew remember --rule --words "<the part of ${ownerName()}'s message that says it, in his language>" <the rule>`);
    const section = input.rule ? RULES_SECTION : FACTS_SECTION;
    const old = input.replace === null ? null : this.pick(this.lines(agentId).filter((line) => line.file === MEMORY_FILE), input.replace);
    if (old && isRule(old) && words === null) throw new UserError(`that line is a rule of ${ownerName()}'s: it changes only on his later words, so give them with --words`);
    const line = `${text} (${words === null ? "" : `«${words}», `}${this.deps.day()})`;
    if (!old) {
      const same = this.lines(agentId).find((item) => item.file === MEMORY_FILE && likeness(withoutStamp(item.text), text) >= SAME && Math.abs(withoutStamp(item.text).length - text.length) < text.length * 0.2);
      if (same) return `memory.md has it already:\n- ${same.text}\nIf yours is the newer wording: --replace "${same.text.slice(0, 60)}"`;
    }
    this.put(agentId, MEMORY_FILE, `# Memory\n\n## ${RULES_SECTION}\n\n## ${FACTS_SECTION}\n`, old && !input.rule && !isRule(old) ? old.section : section, line, "end", old);
    this.deps.store.addEvent("memory-remember", agentId, { section, replaced: old !== null });
    this.deps.changed(agentId);
    return [`memory.md, ${section}: ${line}`, ...this.doubts(agentId, words, input.rule), ...this.similar(agentId, text, [line])].join("\n");
  }

  private task(slug: string): string {
    const name = slug.trim().replace(/^tasks\//, "").replace(/\.md$/, "");
    if (!SLUG.test(name) || name === "general") throw new UserError(`${slug || "(empty)"} is not a task slug`);
    return name;
  }

  note(agentId: string, input: Note): string {
    const slug = this.task(input.slug);
    const dir = this.deps.dir(agentId);
    const file = `tasks/${slug}.md`;
    if (!openSlugs(dir).includes(slug) && closedSlugs(dir).includes(slug)) throw new UserError(`${slug} is closed (closed/${slug}.md): move that file back to tasks/ to open it again`, 409);
    const text = clean(input.text, input.kind === "state" ? LINE_MAX * 2 : LINE_MAX, "the text");
    const words = input.words === null ? null : clean(input.words.replace(/[«»]/g, ""), WORDS_MAX, "--words");
    const section = TASK_SECTIONS[input.kind];
    const day = this.deps.day();
    const quote = words === null ? "" : `«${words}»`;
    const line = input.kind === "decision" ? `${day}: ${text}${quote ? ` (${quote})` : ""}` : `${text} (${quote ? `${quote}, ` : ""}${day})`;
    const doc = new MemoryDoc(readMemory(dir, file) || taskTemplate(slug));
    const moved: string[] = [];
    if (input.kind === "state" && input.replace === null) {
      const forgotten = this.deps.store.forgotten(agentId);
      for (const item of doc.items("State")) {
        doc.remove(item.text, "State");
        if (item.text !== line && !isForgotten(item.text, forgotten)) moved.push(`${day} ${file}, State: ${item.text}`);
      }
      doc.add("State", line, "top");
      keepEarlier(dir, file, moved);
      writeMemory(dir, file, doc.toString());
    } else {
      const old = input.replace === null ? null : this.pick(this.lines(agentId).filter((item) => item.file === file), input.replace);
      if (old && isRule(old) && words === null) throw new UserError(`that line is a decision of ${ownerName()}'s: it changes only on his later words, so give them with --words`);
      const texts = doc.items(section).map((item) => item.text);
      this.put(agentId, file, taskTemplate(slug), section, line, section === "Decisions" && texts.length > 1 && !newestFirst(texts) ? "end" : "top", old);
    }
    this.deps.store.addEvent("memory-note", agentId, { file, section, replaced: input.replace !== null });
    this.deps.changed(agentId);
    const size = readMemory(dir, file).length;
    return [`${file}, ${section}: ${line}`, ...this.doubts(agentId, words, input.kind === "decision"), ...(moved.length > 0 ? [`the State before it (${moved.length === 1 ? "1 line" : `${moved.length} lines`}) is in ${EARLIER_DIR}/${file}`] : []), ...(size > TASK_BUDGET ? [`${file} is ${size} characters, over its budget of ${TASK_BUDGET}: crew task trim ${slug}`] : []), ...this.similar(agentId, text, [line])].join("\n");
  }

  forget(agentId: string, wanted: string, words: string | null): string {
    const { store } = this.deps;
    const dir = this.deps.dir(agentId);
    const line = this.pick(this.lines(agentId), wanted);
    if (isRule(line) && !words?.trim() && !recall(line.text, store.forgotten(agentId), null)) throw new UserError(`that line is a rule or decision of ${ownerName()}'s: give the words with which he took it back, --words "<his words>"`);
    const doc = new MemoryDoc(readMemory(dir, line.file));
    doc.remove(line.text);
    writeMemory(dir, line.file, doc.toString());
    store.addForgotten(agentId, line.text);
    purgeArchive(dir, store.forgotten(agentId).slice(-1));
    store.addEvent("memory-forget", agentId, { file: line.file, section: line.section });
    this.deps.changed(agentId);
    return [`forgotten, for good: ${line.file}: ${line.text}`, ...this.similar(agentId, line.text, [])].join("\n");
  }

  private freeClosed(dir: string, slug: string): string {
    const taken = new Set(closedSlugs(dir));
    let name = slug;
    for (let n = 1; taken.has(name); n += 1) name = `${slug}-${n}`;
    return name;
  }

  close(agentId: string, wanted: string, summary: string): string {
    const slug = this.task(wanted);
    const dir = this.deps.dir(agentId);
    if (!openSlugs(dir).includes(slug)) throw new UserError(`there is no tasks/${slug}.md`, 404);
    const text = clean(summary, LINE_MAX, "the line for log.md");
    const name = this.freeClosed(dir, slug);
    mkdirSync(join(dir, "closed"), { recursive: true });
    renameSync(join(dir, "tasks", `${slug}.md`), join(dir, "closed", `${name}.md`));
    if (!existsSync(join(dir, "log.md"))) writeMemory(dir, "log.md", "# Log\n");
    const log = readMemory(dir, "log.md");
    appendFileSync(join(dir, "log.md"), `${log === "" || log.endsWith("\n") ? "" : "\n"}- ${this.deps.day()} · ${name} · ${text}\n`);
    this.deps.store.addEvent("memory-task-closed", agentId, { slug, file: `closed/${name}.md` });
    this.deps.changed(agentId);
    return `closed: closed/${name}.md, with a line in log.md`;
  }

  trim(agentId: string, wanted: string): string {
    const slug = this.task(wanted);
    const dir = this.deps.dir(agentId);
    const file = `tasks/${slug}.md`;
    const before = readMemory(dir, file);
    if (!before) throw new UserError(`there is no ${file}`, 404);
    if (before.length <= TASK_BUDGET) return `${file} is ${before.length} characters, within its budget of ${TASK_BUDGET}`;
    const doc = new MemoryDoc(before);
    const name = `${slug}-${[1, 2, 3, 4, 5, 6, 7, 8, 9].find((n) => !closedSlugs(dir).includes(`${slug}-${n}`)) ?? Date.now()}`;
    const pointer = `Older lines are in closed/${name}.md (${this.deps.day()})`;
    const moved = new MemoryDoc(`# ${slug}: older lines, moved ${this.deps.day()}\n`);
    const keep = (section: string) => ["State", "Decisions", "Goal"].some((other) => sameSection(other, section));
    const oldest = [...doc.sections()].filter((section) => !keep(section)).reverse().flatMap((section) => {
      const items = doc.items(section);
      return newestFirst(items.map((item) => item.text)) ? items.reverse() : items;
    });
    const decisions = doc.items("Decisions");
    const later = newestFirst(decisions.map((item) => item.text)) ? [...decisions].reverse() : decisions;
    const his = ownerLine(ownerName());
    const held: string[] = [];
    for (const item of [...oldest.filter((line) => !his(line.text)), ...oldest.filter((line) => his(line.text)), ...later.slice(0, Math.max(0, later.length - 5))]) {
      if (doc.toString().length + pointer.length + 3 <= TASK_BUDGET) break;
      moved.add(item.section, item.text);
      if (sameSection(item.section, "Decisions") || his(item.text)) held.unshift(item.text);
      doc.remove(item.text, item.section);
    }
    if (moved.items().length === 0) return `${file} is ${before.length} characters, but only its State, Goal and newest Decisions are left: shorten those yourself`;
    doc.add("Facts", pointer, "end");
    writeMemory(dir, `closed/${name}.md`, moved.toString());
    writeMemory(dir, file, doc.toString());
    this.deps.changed(agentId);
    const shown = held.slice(0, TRIMMED_SHOWN);
    return [
      `moved ${moved.items().length} older lines of ${file} to closed/${name}.md; it is ${doc.toString().length} characters now`,
      ...(held.length > 0 ? [`${held.length} of them may hold what ${ownerName()} said or decided, and no new context sees them there. Put what still holds back: crew note ${slug} --decision`] : []),
      ...shown.map((line) => `- ${line.length > TRIMMED_CHARS ? `${line.slice(0, TRIMMED_CHARS - 1)}…` : line}`),
      ...(held.length > shown.length ? [`and ${held.length - shown.length} older ones, only in closed/${name}.md`] : []),
    ].join("\n");
  }
}
