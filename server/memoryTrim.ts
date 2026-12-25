import type { DocItem, MemoryDoc } from "./memoryDoc.ts";

const KEPT = /^(?:state|goal|sub-?agents?)\b/i;
const DECISIONS = /^decisions?\b/i;
const OWN = /^[\d\s:.,~·-]*\(?(?:mine|my|me|I)\b|\((?:mine|me)\)$/i;
const DATE = /(?<![\w.:/-])(?:(?:(\d{4})-|(?<=^(?:\d{4}-\d{2}-\d{2}: )?)|(?=\d{2}-\d{2}[ ,T~]+\d{1,2}:\d{2}))(\d{2})-(\d{2})(?!-|(?!T\d)\w)|(\d{1,2})\.(\d{2})(?:\.(\d{4}))?(?!\w|\.\d))/g;
const TIME = /(?:^|\d[ ,T~]+)(\d{1,2}):(\d{2})\b/;
const DAY_MS = 24 * 60 * 60_000;
const NO_YEAR_DAYS = 60;
const DECISIONS_KEPT = 5;

const WILL = "(?:(?:also|now|again|still|just|only) )?(?:wants?|wanted|decided|decides|said|says|approved|approves|chose|chooses|picked|rejected|refused|allows?|allowed|confirmed|agreed|agrees|prefers?|ordered|ok|oked|does not want|doesn't want|did not want|will not|won't|asks? (?:for|to|that)|finds|thinks|corrected|cancelled|dropped)";
const NOT_HIS = "(?<!\\b(?:to|for|or|and|from|by|with|on|about|via|told|tell|asks?|asked|asking|waits|waiting|needs|gave|give) )";
const NOT_YET = "(?<!\\b(?:without|after|until|needs|for|before) )";

export type TrimLine = { section: string; text: string; named: boolean };
export type TrimPlan = { stalePlain: TrimLine[]; staleHis: TrimLine[]; alive: TrimLine[] };

function ownerLine(owner: string): (item: DocItem) => boolean {
  const name = owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tests = [
    /\(«[^»]+»(?:, \d{4}-\d{2}-\d{2})?\)$/,
    /\bcall\)?: /i,
    new RegExp(`${NOT_HIS}(?<!\\p{L})${name}(?: \\([^)]*\\))?(?: (?:on|\\d)[^:;.]{0,25})?: `, "iu"),
    new RegExp(`${NOT_HIS}(?<!\\p{L})(?:${name}|he) ${WILL}(?!\\p{L})`, "iu"),
    new RegExp(`${NOT_YET}(?<!\\p{L})(?:${name}'s|his) (?:decisions?|words|wish(?:es)?|rules?|choice|yes|no)(?!\\p{L})`, "iu"),
  ];
  const notes = new RegExp(`\\bfrom ${name}(?!\\p{L})`, "iu");
  return (item) => tests.some((test) => test.test(item.text)) || notes.test(item.section) || (DECISIONS.test(item.section) && !OWN.test(item.text));
}

function dayNumber(year: number, month: number, day: number): number | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.getTime() / DAY_MS : null;
}

export function dayOf(text: string, today: string): number | null {
  const now = Date.parse(today) / DAY_MS;
  const thisYear = Number(today.slice(0, 4));
  const days = [...text.matchAll(DATE)].flatMap((found) => {
    const year = found[1] ?? found[6];
    const month = Number(found[2] ?? found[5]);
    const day = Number(found[3] ?? found[4]);
    const named = year ? [dayNumber(Number(year), month, day)] : [thisYear, thisYear - 1].map((guess) => dayNumber(guess, month, day)).filter((guess) => guess !== null && guess > now - NO_YEAR_DAYS);
    return named.filter((value) => value !== null && value <= now) as number[];
  });
  return days.length > 0 ? Math.max(...days) : null;
}

type Moment = { item: DocItem; day: number | null; time: number | null };

function step(a: Moment, b: Moment): number {
  if (a.day !== null && b.day !== null && a.day !== b.day) return Math.sign(b.day - a.day);
  return a.time !== null && b.time !== null ? Math.sign(b.time - a.time) : 0;
}

function oldestFirst(items: DocItem[], today: string): { item: DocItem; day: number }[] {
  const lines: Moment[] = items.map((item) => {
    const time = TIME.exec(item.text);
    return { item, day: dayOf(item.text, today), time: time ? Number(time[1]) * 60 + Number(time[2]) : null };
  });
  const placed = lines.filter((line) => line.day !== null || line.time !== null);
  const turn = placed.slice(1).reduce((sum, line, index) => sum + step(placed[index]!, line), 0);
  const section = items[0]?.section ?? "";
  const dated = lines.some((line) => line.day !== null);
  if (turn < 0 || (turn === 0 && dated && !DECISIONS.test(section))) lines.reverse();
  let last = lines.find((line) => line.day !== null)?.day ?? dayOf(section, today) ?? 0;
  return lines.map((line) => ({ item: line.item, day: (last = line.day ?? last) }));
}

export function isPointer(text: string, slug: string): boolean {
  return /^older\b.*\bclosed\//i.test(text) || text.includes(`closed/${slug}-`) || text.includes(`facts/${slug}`);
}

export function joinPointers(doc: MemoryDoc, slug: string, today: string): void {
  const old = doc.items().filter((item) => /^Older lines are in closed\/\S+\.md(?: \([\d-]+\))?$/.test(item.text) && item.text.includes(`closed/${slug}-`));
  for (const item of old) doc.remove(item.text, item.section);
  if (!doc.items().some((item) => item.text.includes(`closed/${slug}-*`))) doc.add("Facts", `Older lines are in closed/${slug}-*.md (${today})`, "end");
}

export function trimPlan(doc: MemoryDoc, slug: string, today: string, owner: string): TrimPlan {
  const his = ownerLine(owner);
  const items = doc.items();
  const sections = doc.sections().filter((section) => !KEPT.test(section));
  const lines = [...sections.filter((section) => !DECISIONS.test(section)), ...sections.filter((section) => DECISIONS.test(section))]
    .flatMap((section) => oldestFirst(items.filter((item) => item.section === section && !isPointer(item.text, slug)), today))
    .map(({ item, day }) => ({ section: item.section, text: item.text, day, his: his(item), decision: DECISIONS.test(item.section) }))
    .sort((a, b) => a.day - b.day);
  const newest = new Set(lines.filter((line) => line.decision && line.his).slice(-DECISIONS_KEPT));
  const yesterday = Date.parse(today) / DAY_MS - 1;
  const old = (line: (typeof lines)[number]) => line.day < yesterday && !newest.has(line);
  const pick = (test: (line: (typeof lines)[number]) => boolean): TrimLine[] => lines.filter(test).map((line) => ({ section: line.section, text: line.text, named: line.his || line.decision }));
  return {
    stalePlain: pick((line) => old(line) && !line.his),
    staleHis: pick((line) => old(line) && line.his),
    alive: [...pick((line) => !old(line) && !line.his), ...pick((line) => !old(line) && line.his)],
  };
}
