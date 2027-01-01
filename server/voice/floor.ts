import { asksFor, GO_AHEAD } from "./address.ts";
import type { SwitchTarget } from "./call.ts";
import type { MeetingScope, RoomSeat, SeatPlace } from "./room.ts";

export type Speaker = { agentId: string; name: string; environment: SeatPlace | null };
export type FloorRoute = { to: SwitchTarget; question: string } | { error: string };
export type FloorLine = { who: "andrei" | "agent"; text: string; at: string; speaker?: RoomSeat; floorVersion?: number; utteranceId?: string };
export type Invitation = { target: string; taskId?: string; text?: string };
export type Output =
  | { type: "invite"; id: string; input: Invitation }
  | { type: "phase"; phase: string }
  | { type: "stop" }
  | { type: "left" }
  | { type: "hangup" }
  | { type: "line"; index: number; line: FloorLine }
  | { type: "audio"; item: number; mime: string; kind: string; data: string; words?: string }
  | { type: "presentation"; frame: Record<string, unknown> }
  | { type: "error"; message: string }
  | { type: "hand" };
export type GuestRequest =
  | { type: "invited"; id: string; result: string; error?: boolean }
  | { type: "words"; text: string; id: string; first: boolean; report?: boolean; language: string | null; refused?: string }
  | { type: "hear" | "cut" | "quiet" | "leave" }
  | { type: "present"; frame: Record<string, unknown> }
  | { type: "assign"; taskId: string; text: string }
  | { type: "reserve" };

export function identity(person: Speaker): string {
  return JSON.stringify([person.environment?.name.toLowerCase() ?? "", person.agentId]);
}

export function asTarget(person: Speaker): SwitchTarget {
  return person.environment ? { environment: person.environment.name, agentId: person.agentId } : { agentId: person.agentId };
}

const LETTERS: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

function key(name: string): string {
  return name.toLowerCase().replace(/(?<=[оo\s_-])(?:ван|один|one)$/u, "1").replace(/[^\p{L}\d]/gu, "")
    .replace(/[а-яё]/gu, (letter) => LETTERS[letter]!).replace(/ph/g, "f").replace(/c(?=[aouklr])/g, "k").replace(/x/g, "ks");
}

const LEAD = "(?:(?:ok(?:ay)?|please|now|and|а|ну|и|теперь|давай|сейчас|пожалуйста)[,\\s]+)*";
const REQUEST = new RegExp(`^${LEAD}(?:(?:i (?:want|would like) to |let me |can i |i['’]d like to )?(?:hear(?: from)?|listen to|talk to|speak to)|(?:switch|transfer|connect)(?: me)? to|call(?: on)?|bring in|give the floor to|share with|(?:я )?хочу (?:послушать|услышать|поговорить с)|(?:послушаем|позови|пригласи|подключи|дай слово|переключи(?: меня)? на|переведи(?: меня)? на|соедини(?: меня)? с))\\s+`, "iu");
const SPEAK = /^(?:go ahead|you can speak|говори(?:те)?)[, ]+/iu;
const YOUR_TURN = /^давай(?:те)?[, ]+/iu;
const NEXT = /^(?:(?:now|please|ну|теперь)[, ]+)?(?:go ahead|you can speak|говори(?:те)?|кто первый|следующий)(?:[, ]+please)?[.!?…]*$/iu;
const BACK = /^(?:(?:switch|take me) back|(?:верни|переключи|переведи) меня(?: (?:назад|обратно))?)[.!?…]*$/iu;
const CLEAN = /^(?:the |agent |агент(?:а|у|ом)? )| (?:agent|bird|агент(?:а|у|ом)?|please|пожалуйста)$/giu;
const KIND = /^(?:project|проект[уа]?|bird|птиц[аеуы]|server|сервер(?:а|у|ом)?|agent|агент(?:а|у|ом)?)$/iu;
const CASE_ENDING = /(?:а|у|е|ы|ой|ом|ем|я|ю)$/iu;

function spellings(head: string, inflected: boolean): Set<string> {
  const heads = [head];
  const stem = head.replace(CASE_ENDING, "");
  if (inflected && stem !== head && stem.length > 1) heads.push(stem, `${stem}а`, `${stem}й`, `${stem}я`);
  const keys = new Set<string>();
  for (const one of heads) {
    const spoken = key(one);
    if (!spoken) continue;
    keys.add(spoken);
    if (/^г/iu.test(one)) keys.add("h" + spoken.slice(1));
  }
  return keys;
}

export function voiceRoute(raw: string, seats: RoomSeat[], roster: Speaker[], servers: SeatPlace[], home: string | null, scopes: readonly MeetingScope[] = []): FloorRoute | null {
  const text = raw.trim();
  if (NEXT.test(text)) {
    const next = seats.filter((one) => one.handRaised).sort((a, b) => (a.handOrder ?? Infinity) - (b.handOrder ?? Infinity))[0];
    return next ? { to: asTarget(next), question: "" } : null;
  }
  if (BACK.test(text) && seats[1]) return { to: asTarget(seats[1]), question: "" };
  const asked = REQUEST.exec(text) ?? SPEAK.exec(text);
  const turn = asked ? null : YOUR_TURN.exec(text);
  const request = asked ?? turn;
  const rest = text.slice(request?.[0].length ?? 0);
  const parts = rest.split(/\s*(?:[,;:!?…]|\.\s+|\s+[—–]\s+)\s*/u, 1);
  const rawHead = parts[0]!.trim().replace(/[.]+$/u, "").replace(/^the /iu, "");
  const bird = /^(?:bird|птиц[аеуы])\s+/iu.test(rawHead);
  const project = /^(?:project|проект[уа]?)\s+/iu.test(rawHead);
  const head = rawHead.replace(/^(?:project|проект[уа]?|bird|птиц[аеуы]|server|сервер(?:а|у|ом)?)\s+/iu, "").replace(CLEAN, "").replace(CLEAN, "").trim();
  const addressed = rest.slice(parts[0]!.length).replace(/^[.:,;!?…\s—–]+/u, "").trim();
  if (!head || KIND.test(head) || (!request && !asksFor(addressed))) return null;
  const question = GO_AHEAD.test(addressed) || /^(?:please|пожалуйста)[.!]*$/iu.test(addressed) ? "" : addressed;
  const variants = spellings(head, !!request);
  if (!variants.size) return null;
  const matches = (name: string) => variants.has(key(name));
  const byServer = !project && !bird && !turn ? servers.filter((one) => matches(one.name)) : [];
  if (byServer.length === 1) return { to: { environment: byServer[0]!.name }, question };
  const error = "Several birds or servers have that name. Please name the bird and its server.";
  if (byServer.length > 1) return { error };
  const projects = bird || turn ? [] : scopes.filter((s) => s.kind === "project" && [s.name, s.name + " on " + s.environment, s.name + " на " + s.environment].some(matches));
  const candidates = new Map<string, Speaker>();
  for (const one of [...roster, ...seats]) {
    const place = one.environment?.name ?? home ?? "";
    if ([one.agentId, one.name].some((n) => [n, n + " on " + place, n + " на " + place, place + "/" + n].some(matches))) candidates.set(identity(one), one);
  }
  if (projects.length && (project || request || !candidates.size)) {
    if (projects.length > 1) return { error: "Several projects match. Please name the server." };
    const scope = projects[0]!;
    if (scope.error || !scope.agentId) return { error: scope.error ?? error };
    return { to: scope.local || !scope.environment ? { agentId: scope.agentId } : { environment: scope.environment, agentId: scope.agentId }, question };
  }
  if (project || !candidates.size) return null;
  if (candidates.size > 1) return { error };
  const [who, one] = [...candidates][0]!;
  if (turn && !seats.some((seat) => seat.handRaised && identity(seat) === who)) return null;
  return { to: asTarget(one), question };
}
