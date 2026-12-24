export type Spoken = { at: string; text: string; agentId: string };
export type QuoteDoubts = { left: string[]; foreign: string[]; unknown: string[]; question: boolean; spoken: { at: string; agentId: string; text: string } | null };

type Word = { key: string; start: number; end: number };
type Found = { spoken: Spoken; sentences: Sentence[]; left: string[]; foreign: string[]; far: boolean; cost: number };
type Sentence = { start: number; end: number; text: string };

const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean));

const FILLERS = words(`
  э эм м мм а и ну вот типа короче это как бы так общем вообще значит слушай смотри просто прям прямо же там то еще уже тоже да окей ок
  блядь бля блин нахуй нафиг сука uh um uhm er erm hm hmm like well so just oh ah please yeah okay ok`);
const LIGHT = words(`
  я ты он она оно мы вы они мне меня мной тебе тебя тобой ему его ей ее нам нас вам вас им их у в во на с со к ко о об от до по из за для при про через над под
  чтобы что чего чем где когда который которая которые которое которых которому этот эта эти этого этой этом этому эту тот те та того той том тому ту
  такой такая такие такого быть был была были было будет будут будешь есть свой свою свои сейчас щас теперь потом тогда здесь тут туда сюда сам сама сами очень
  какой какая какие самое нибудь либо или the a an of to in on at for with by from is are was were be been it its this that these those
  i you he she we they me him her us them my your his our their do does did will would and or`);
const WEIGHTY = words(`
  не нет ни нельзя никогда никак без кроме только если пока хотя но наверное наверно возможно может могу вероятно кажется похоже вроде думаю предполагаю
  насколько понимаю помню ошибаюсь видимо можно пожалуй сомневаюсь уверен знаю иногда обычно скорее примерно
  not no never without except unless only if until while but maybe perhaps probably possibly might could think guess suppose seems unsure sometimes usually roughly`);
const ASKING = words("почему зачем нахуя нахуй хули сколько как какой какая какое какие кто где когда чей чья чьи why what who whose where how which when");
const REQUESTS = words("можешь можете можем можно сможешь давай давайте could can would shall let");
const DENIALS = words("не нет нельзя not never");
const HEDGE = /(?<!\p{L})(?:наверное|наверно|возможно|вероятно|кажется|похоже|вроде|предполагаю|насколько|видимо|пожалуй|как будто|по-моему|может быть|не уверен|maybe|perhaps|probably|i guess|not sure|it seems)(?!\p{L}).{0,25}$/isu;

const BREAK = /…|\.{3}|\s\/\s|\[[^\]]*\]/;
const HEAVY_WORDS = 3;
const HEAVY_RUN = 4;
const FAR = 0.45;
const KEY = 4;
const LEAST_SHARED = 0.3;
const TRIES = 5;
const CELLS = 60_000;
const ASKED_EARLY = 6;
const SHOWN = 600;
const BLOCK = 1200;
const SENTENCE_END = /(?<!\.)[.!?](?!\.)|\n/;

const LATIN: Record<string, string> = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sh", ъ: "", ы: "i", ь: "", э: "e", ю: "u", я: "a" };
export const latin = (word: string) => [...word].map((letter) => LATIN[letter] ?? letter).join("");
const flat = (text: string) => text.toLowerCase().replaceAll("ё", "е");
const squeezed = (word: string) => word.replace(/(.)\1{2,}/gu, "$1");

function rawWords(text: string): Word[] {
  return [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => ({ key: squeezed(flat(match[0])), start: match.index, end: match.index + match[0].length }));
}

function wordsOf(text: string): Word[] {
  const all = rawWords(text);
  const out: Word[] = [];
  all.forEach((word, index) => {
    const next = all[index + 1];
    const between = text.slice(word.end, next?.start ?? word.end + 3);
    const broken = /^\s*--/.test(between) || (next !== undefined && /^-\s*$/.test(between) && word.key !== next.key && (word.key.length === 1 || next.key.startsWith(word.key)));
    const last = out.at(-1);
    const repeated = last?.key === word.key && !SENTENCE_END.test(text.slice(last.end, word.start));
    if (!broken && !repeated && !FILLERS.has(word.key)) out.push(word);
  });
  return out;
}

type Sound = { key: string; latin: string; letters: number };

function soundOf(key: string): Sound {
  const text = latin(key);
  let letters = 0;
  for (let index = 0; index < text.length; index += 1) letters |= 1 << (text.charCodeAt(index) % 32);
  return { key, latin: text, letters };
}

function bits(value: number): number {
  let count = 0;
  for (let rest = value; rest !== 0; rest &= rest - 1) count += 1;
  return count;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

function sameWord(a: Sound, b: Sound): boolean {
  if (a.key === b.key) return true;
  const least = Math.min(a.latin.length, b.latin.length);
  const most = Math.max(a.latin.length, b.latin.length);
  if (least < 4 || WEIGHTY.has(a.key) || WEIGHTY.has(b.key)) return false;
  let shared = 0;
  while (shared < least && a.latin[shared] === b.latin[shared]) shared += 1;
  if (shared >= Math.max(4, Math.ceil(most / 2))) return true;
  const allowed = most >= 8 ? 3 : most >= 6 ? 2 : 1;
  return most - least <= allowed && bits(a.letters ^ b.letters) <= 2 * allowed && distance(a.latin, b.latin) <= allowed;
}

type Aligned = { from: number; to: number; cost: number; missing: Word[][]; foreign: number[]; replaced: Word[] };
const LEFT_OUT = 0.9;
const LEFT_OUT_MORE = 0.1;
const ADDED = 1.5;
const CHANGED = 1.6;

function align(quote: Word[], said: Word[]): Aligned {
  const width = said.length + 1;
  const kinds = new Map<string, number>();
  const kindOf = said.map((word) => kinds.get(word.key) ?? (kinds.set(word.key, kinds.size), kinds.size - 1));
  const sounds = [...kinds.keys()].map(soundOf);
  const same = quote.map((word) => {
    const sound = soundOf(word.key);
    return sounds.map((other) => sameWord(sound, other));
  });
  const cost = new Float64Array((quote.length + 1) * width);
  const gap = new Float64Array((quote.length + 1) * width).fill(Infinity);
  for (let i = 1; i <= quote.length; i += 1) {
    cost[i * width] = i * ADDED;
    for (let j = 1; j < width; j += 1) {
      const at = i * width + j;
      gap[at] = Math.min(cost[at - 1]! + LEFT_OUT, gap[at - 1]! + LEFT_OUT_MORE);
      cost[at] = Math.min(cost[at - width - 1]! + (same[i - 1]![kindOf[j - 1]!] ? 0 : CHANGED), cost[at - width]! + ADDED, gap[at]!);
    }
  }
  const last = quote.length * width;
  let to = 0;
  for (let j = 1; j < width; j += 1) if (cost[last + j]! < cost[last + to]!) to = j;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const out: Aligned = { from: 0, to, cost: cost[last + to]!, missing: [], foreign: [], replaced: [] };
  let i = quote.length;
  let j = to;
  while (i > 0) {
    const at = i * width + j;
    const equal = j > 0 && same[i - 1]![kindOf[j - 1]!]!;
    if (j > 0 && near(cost[at]!, cost[at - width - 1]! + (equal ? 0 : CHANGED))) {
      if (!equal) {
        out.foreign.unshift(i - 1);
        out.replaced.push(said[j - 1]!);
      }
      i -= 1;
      j -= 1;
    } else if (near(cost[at]!, cost[at - width]! + ADDED)) {
      out.foreign.unshift(i - 1);
      i -= 1;
    } else {
      const run: Word[] = [];
      let opened = false;
      while (!opened) {
        opened = near(gap[i * width + j]!, cost[i * width + j - 1]! + LEFT_OUT);
        run.unshift(said[j - 1]!);
        j -= 1;
      }
      out.missing.unshift(run);
    }
  }
  out.from = j;
  return out;
}

function sentencesOf(text: string): Sentence[] {
  return [...text.matchAll(/\S(?:[^.!?…\n]|[.!?…](?=[^\s.!?…]))*[.!?…]*/gu)].map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[0] })).filter((sentence) => /[\p{L}\p{N}]/u.test(sentence.text));
}

function asks(sentence: string): boolean {
  if (!/\?[^\p{L}\p{N}]*$/u.test(sentence)) return false;
  const keys = rawWords(sentence).map((word) => word.key);
  const asking = keys.findIndex((key) => ASKING.has(key));
  const request = keys.findIndex((key) => REQUESTS.has(key));
  if (request >= 0 && (asking < 0 || request < asking)) return false;
  return asking <= ASKED_EARLY;
}

function runs(text: string, quote: Word[], indices: number[]): string[] {
  const out: { from: number; to: number }[] = [];
  for (const index of indices) {
    const open = out.at(-1);
    if (open && open.to === index - 1) open.to = index;
    else out.push({ from: index, to: index });
  }
  return out.map((run) => text.slice(quote[run.from]!.start, quote[run.to]!.end));
}

function before(text: string, sentence: Sentence, at: number): string | null {
  const lead = text.slice(sentence.start, at);
  const last = rawWords(lead).at(-1);
  if (last && DENIALS.has(last.key) && /^[^\p{L}\p{N}]*$/u.test(lead.slice(last.end))) return lead.slice(last.start, last.end);
  return HEDGE.exec(lead)?.[0].replace(/[\s,:;–—-]+$/u, "") ?? null;
}

function compare(piece: string, quote: Word[], spoken: Spoken, front: boolean): Found {
  const said = wordsOf(spoken.text);
  const got = align(quote, said);
  const tells = (word: Word) => !LIGHT.has(word.key);
  const foreign = got.foreign.map((index) => quote[index]!);
  const all = [...got.missing.flat(), ...foreign, ...got.replaced];
  const heavy = all.some((word) => WEIGHTY.has(word.key)) || got.missing.some((run) => run.length >= HEAVY_RUN) || foreign.length >= HEAVY_RUN || got.missing.flat().filter(tells).length + foreign.filter(tells).length >= HEAVY_WORDS;
  const start = said[got.from]?.start ?? 0;
  const end = said[got.to - 1]?.end ?? 0;
  const sentences = sentencesOf(spoken.text).filter((sentence) => sentence.start < end && sentence.end > start && wordsOf(sentence.text).length > 0);
  const lead = front && sentences[0] ? before(spoken.text, sentences[0], start) : null;
  const left = heavy ? got.missing.filter((run) => run.length >= HEAVY_RUN || run.some((word) => tells(word) || WEIGHTY.has(word.key))).map((run) => spoken.text.slice(run[0]!.start, run.at(-1)!.end)) : [];
  return { spoken, sentences, left: [...(lead ? [lead] : []), ...left], foreign: heavy ? runs(piece, quote, got.foreign) : [], far: got.to <= got.from || foreign.length > quote.length * FAR, cost: got.cost };
}

type Heard = { items: { spoken: Spoken; text: string }[]; holders: Map<string, boolean[]> };

function passages(spoken: Spoken): Spoken[] {
  const { text } = spoken;
  if (text.length <= 2 * BLOCK) return [spoken];
  const cuts = [0];
  while (text.length - cuts.at(-1)! > BLOCK) {
    const from = cuts.at(-1)!;
    const ends = [...text.slice(from + BLOCK / 2, from + BLOCK).matchAll(/[.!?…]\s|\n/g)];
    cuts.push(ends.length > 0 ? from + BLOCK / 2 + ends.at(-1)!.index + 1 : from + BLOCK);
  }
  return cuts.slice(0, -1).map((from, index) => ({ ...spoken, text: text.slice(from, cuts[index + 2] ?? text.length) }));
}

function closest(piece: string, heard: Heard, front: boolean): Found | null {
  const quote = wordsOf(piece);
  if (quote.length === 0) return null;
  const keys = [...new Set(quote.map((word) => word.key.slice(0, KEY)))];
  const holders = keys.map((key) => {
    const known = heard.holders.get(key) ?? heard.items.map((item) => item.text.includes(key));
    heard.holders.set(key, known);
    return known;
  });
  const weights = holders.map((list) => Math.log((heard.items.length + 2) / (list.filter(Boolean).length + 1)));
  const sum = weights.reduce((total, weight) => total + weight, 0);
  const ranked = heard.items
    .map((item, order) => ({ item, order, shared: weights.reduce((total, weight, key) => total + (holders[key]![order] ? weight : 0), 0) / sum }))
    .filter((entry) => entry.shared >= LEAST_SHARED)
    .sort((a, b) => b.shared - a.shared || b.order - a.order);
  let best: Found | null = null;
  let cells = 0;
  for (const [index, { item, shared }] of ranked.entries()) {
    if (index >= TRIES && (shared < 1 - 1e-9 || cells > CELLS)) break;
    const found = compare(piece, quote, item.spoken, front);
    cells += (quote.length * item.text.length) / 6;
    if (!best || found.cost < best.cost - 1e-9) best = found;
    if (best.cost === 0) break;
  }
  return best;
}

const clean = (found: Found | null) => found !== null && !found.far && found.left.length === 0 && found.foreign.length === 0;

function match(piece: string, heard: Heard, front: boolean): Found[] | null {
  const found = closest(piece, heard, front);
  if (clean(found)) return [found!];
  const sentences = sentencesOf(piece);
  const each = sentences.length > 1 ? sentences.map((sentence, index) => closest(sentence.text, heard, front && index === 0)) : [];
  if (each.length > 0 && each.every((item) => item === null || !item.far) && new Set(each.flatMap((item) => (item ? [item.spoken] : []))).size > 1) return each.filter((item) => item !== null);
  return found && !found.far ? [found] : null;
}

function check(quote: string, decides: boolean, spoken: Spoken[]): QuoteDoubts {
  const heard: Heard = { items: spoken.flatMap(passages).map((item) => ({ spoken: item, text: flat(item.text) })), holders: new Map() };
  const pieces = quote.split(BREAK).map((text, index) => ({ text: text.trim(), first: index === 0 }));
  const out: QuoteDoubts = { left: [], foreign: [], unknown: [], question: false, spoken: null };
  const found: Found[] = [];
  for (const piece of pieces) {
    const count = wordsOf(piece.text).length;
    if (count === 0) continue;
    const got = match(piece.text, heard, piece.first);
    if (got) found.push(...got);
    else if (count >= HEAVY_WORDS) out.unknown.push(piece.text);
  }
  out.left = found.flatMap((item) => item.left);
  out.foreign = found.flatMap((item) => item.foreign);
  out.question = decides && out.unknown.length === 0 && found.length > 0 && found.every((item) => item.sentences.length > 0 && item.sentences.every((sentence) => asks(sentence.text)));
  const shown = found.find((item) => item.left.length > 0 || item.foreign.length > 0) ?? (out.question ? found[0] : undefined);
  if (shown) {
    const text = shown.spoken.text.slice(shown.sentences[0]?.start ?? 0, shown.sentences.at(-1)?.end).replace(/\s+/g, " ");
    out.spoken = { at: shown.spoken.at, agentId: shown.spoken.agentId, text: text.length > SHOWN ? `${text.slice(0, SHOWN - 1)}…` : text };
  }
  return out;
}

export function quoteDoubts(quote: string, decides: boolean, spoken: Spoken[], further: () => Spoken[] = () => []): QuoteDoubts | null {
  let doubts = check(quote, decides, spoken);
  if (doubts.unknown.length > 0) {
    const wider = check(quote, decides, further());
    if (wider.unknown.length < doubts.unknown.length) doubts = wider;
  }
  return doubts.question || [doubts.left, doubts.foreign, doubts.unknown].some((list) => list.length > 0) ? doubts : null;
}

const quoted = (parts: string[]) => parts.map((part) => `«${part.replace(/\s+/g, " ")}»`).join(", ");

export function doubtLines(doubts: QuoteDoubts): string[] {
  return [
    ...(doubts.left.length > 0 ? [`left out without "…": ${quoted(doubts.left)}`] : []),
    ...(doubts.foreign.length > 0 ? [`not in his words: ${quoted(doubts.foreign)}`] : []),
    ...(doubts.unknown.length > 0 ? [`Crew has no message of his with these words: ${quoted(doubts.unknown)}`] : []),
    ...(doubts.question ? ["it is a question in his words: did he decide it?"] : []),
  ];
}
