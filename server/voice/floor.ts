import { asksFor, GO_AHEAD } from "./address.ts";
import type { DrawingMark } from "../presentation/selection.ts";
import type { SwitchTarget } from "./call.ts";
import type { MeetingScope, RoomSeat, SeatPlace } from "./room.ts";

export type Speaker = { agentId: string; name: string; environment: SeatPlace | null };
export type FloorRoute = { to: SwitchTarget; question: string } | { error: string; question?: string };
export type FloorLine = { who: "andrei" | "agent"; text: string; at: string; speaker?: RoomSeat; floorVersion?: number; utteranceId?: string };
export type Invitation = { target: string; taskId?: string; text?: string };
export type HandoffReceipt = { id: string; agentId: string; name: string; server: string | null };
export type Output =
  | { type: "handoff"; id: string; target: string }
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
  | { type: "words"; text: string; id: string; first: boolean; report?: boolean; language: string | null; refused?: string; drawing?: DrawingMark }
  | { type: "hear" | "cut" | "quiet" }
  | { type: "leave"; receipt?: HandoffReceipt }
  | { type: "handoff-refused"; id: string; error: string }
  | { type: "present"; frame: Record<string, unknown> }
  | { type: "assign"; taskId: string; text: string }
  | { type: "reserve"; anchor?: string; localDemo?: 1 };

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
const REQUEST = new RegExp(`^${LEAD}(?:(?:i (?:want|would like) to |let me |can i |i['’]d like to )?(?:hear(?: from)?|listen to|talk to|speak to)|(?:switch|transfer|connect)(?: me)? to|call(?: on)?|bring in|give the floor to|share with|(?:я )?хочу (?:послушать|услышать|поговорить с)|(?:послушаем|позови|пригласи|подключи(?: меня к)?|дай слово|переключи(?: меня)? на|переведи(?: меня)? на|соедини(?: меня)? с))\\s+`, "iu");
const SPEAK = /^(?:go ahead|you can speak|говори(?:те)?)[, ]+/iu;
const YOUR_TURN = /^давай(?:те)?[, ]+/iu;
const NEXT = /^(?:(?:now|please|ну|теперь)[, ]+)?(?:go ahead|you can speak|говори(?:те)?|кто первый|следующий)(?:[, ]+please)?[.!?…]*$/iu;
const BACK = /^(?:(?:switch|take me) back|(?:верни|переключи|переведи) меня(?: (?:назад|обратно))?)[.!?…]*$/iu;
const CLEAN = /^(?:the |agent |агент(?:а|у|ом)? )| (?:agent|bird|агент(?:а|у|ом)?|please|пожалуйста)$/giu;
const KIND = /^(?:project|проект[уа]?|bird|птиц(?:[аеуы]|ей)|server|сервер(?:а|у|ом)?|agent|агент(?:а|у|ом)?)$/iu;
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

export function addressPrefix(raw: string): string | null {
  const text = raw.trim().replace(/[\s.,;:!?…—–-]+$/u, "");
  if (NEXT.test(text) || BACK.test(text)) return null;
  const request = REQUEST.exec(text + " ") ?? SPEAK.exec(text + " ");
  if (!request) return null;
  const rest = text.slice(request[0].length).trim().replace(/^the /iu, "");
  return !rest || KIND.test(rest) ? text : null;
}

export function startsCommand(text: string): boolean {
  return REQUEST.test(text) || SPEAK.test(text) || NEXT.test(text) || BACK.test(text);
}

function address(text: string) {
  const asked = REQUEST.exec(text) ?? SPEAK.exec(text);
  const turn = asked ? null : YOUR_TURN.exec(text);
  const request = asked ?? turn;
  const rest = text.slice(request?.[0].length ?? 0);
  const parts = rest.split(/\s*(?:[,;:!?…]|\.\s+|\s+[—–]\s+)\s*/u, 1);
  const rawHead = parts[0]!.trim().replace(/[.]+$/u, "").replace(/^the /iu, "");
  const bird = /^(?:bird|птиц(?:[аеуы]|ей))\s+/iu.test(rawHead);
  const project = /^(?:project|проект[уа]?)\s+/iu.test(rawHead);
  const labels = rawHead.replace(/ (?:please|пожалуйста)$/iu, "").split(/\s+/u);
  const direct = (labels.length === 2 || /^the\s/iu.test(rest)) && !/^(?:this|that|my|our|your|his|her|their|a|an)\s/iu.test(rawHead);
  const labelled = KIND.test(labels[0]!) || ((!!request || direct) && KIND.test(labels.at(-1)!));
  const head = rawHead.replace(/^(?:project|проект[уа]?|bird|птиц(?:[аеуы]|ей)|server|сервер(?:а|у|ом)?)\s+/iu, "").replace(CLEAN, "").replace(CLEAN, "").trim();
  const addressed = rest.slice(parts[0]!.length).replace(/^[.:,;!?…\s—–]+/u, "").trim();
  if (!head || KIND.test(head) || (!request && !asksFor(addressed))) return null;
  const question = GO_AHEAD.test(addressed) || /^(?:please|пожалуйста)[.!]*$/iu.test(addressed) ? "" : addressed;
  const slash = /^([^/]+)\/(.+)$/u.exec(head);
  const on = /^(.+?)\s+(?:on|на)\s+(.+)$/iu.exec(head);
  const place = slash?.[1] ?? on?.[2];
  return { head: slash?.[2] ?? on?.[1] ?? head, place, labelled, bird: bird || (!!slash && !project), project, request, turn, question };
}

export function rosterFor(text: string, route: FloorRoute | null, servers: readonly SeatPlace[]): SeatPlace | "all" | null {
  if (NEXT.test(text) || BACK.test(text)) return null;
  const name = address(text);
  if (!name) return null;
  if (route && "to" in route && "environment" in route.to && !route.to.agentId) return null;
  if (!name.place) return "all";
  const variants = spellings(name.place, !!name.request);
  const matches = servers.filter((server) => variants.has(key(server.name)));
  if (matches.length !== 1) return "all";
  return route && "to" in route ? null : matches[0]!;
}

export function explicitlyAddressedQuestion(text: string, servers: readonly SeatPlace[]): boolean {
  const name = address(text);
  if (!name?.question) return false;
  if (name.labelled || name.bird) return true;
  if (!name.place) return REQUEST.test(text) && !/^(?:me|us|меня|нас)(?:\s|$)/iu.test(name.head);
  const places = spellings(name.place, !!name.request);
  return !!name.request || servers.some((s) => places.has(key(s.name)));
}

export function voiceRoute(raw: string, seats: RoomSeat[], roster: Speaker[], servers: SeatPlace[], home: string | null, scopes: readonly MeetingScope[] = []): FloorRoute | null {
  const text = raw.trim();
  if (NEXT.test(text)) {
    const next = seats.filter((one) => one.handRaised).sort((a, b) => (a.handOrder ?? Infinity) - (b.handOrder ?? Infinity))[0];
    return next ? { to: asTarget(next), question: "" } : null;
  }
  if (BACK.test(text) && seats[1]) return { to: asTarget(seats[1]), question: "" };
  const name = address(text);
  if (!name) return null;
  const { head, place, bird, project, request, turn, question } = name;
  const refuse = (error: string): FloorRoute => question ? { error, question } : { error };
  const variants = spellings(head, !!request);
  if (!variants.size) return null;
  const matches = (name: string) => variants.has(key(name));
  const byServer = !place && !project && !bird && !turn ? servers.filter((one) => matches(one.name)) : [];
  if (byServer.length === 1) return { to: { environment: byServer[0]!.name }, question };
  const error = "Several birds or servers have that name. Please name the bird and its server.";
  if (byServer.length > 1) return refuse(error);
  const places = place ? spellings(place, !!request) : null;
  const onServer = (server: string | null) => !places || places.has(key(server ?? home ?? ""));
  const projects = bird || turn ? [] : scopes.filter((s) => s.kind === "project" && onServer(s.environment) && matches(s.name));
  const candidates = new Map<string, Speaker>();
  for (const one of [...roster, ...seats]) {
    if (onServer(one.environment?.name ?? home) && (matches(one.agentId) || matches(one.name))) candidates.set(identity(one), one);
  }
  if (projects.length && (project || request || !candidates.size)) {
    if (projects.length > 1) return refuse("Several projects match. Please name the server.");
    const scope = projects[0]!;
    if (scope.error || !scope.agentId) return refuse(scope.error ?? error);
    return { to: scope.local || !scope.environment ? { agentId: scope.agentId } : { environment: scope.environment, agentId: scope.agentId }, question };
  }
  if (project || !candidates.size) return null;
  if (candidates.size > 1) return refuse(error);
  const [who, one] = [...candidates][0]!;
  if (turn && !seats.some((seat) => seat.handRaised && identity(seat) === who)) return null;
  return { to: asTarget(one), question };
}
