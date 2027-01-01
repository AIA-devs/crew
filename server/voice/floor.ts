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
  | { type: "line"; index: number; line: FloorLine }
  | { type: "audio"; item: number; mime: string; kind: string; data: string; words?: string }
  | { type: "presentation"; frame: Record<string, unknown> }
  | { type: "error"; message: string }
  | { type: "hand" };
export type GuestRequest =
  | { type: "invited"; id: string; result: string; error?: boolean }
  | { type: "words"; text: string; id: string; first: boolean; report?: boolean; language: string | null }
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

const REQUEST = /^(?:(?:ok(?:ay)?|please|now|and|а|ну|и|теперь|давай|сейчас|пожалуйста)[,\s]+)*(?:(?:i (?:want|would like) to |let me |can i |i['’]d like to )?(?:hear(?: from)?|listen to|talk to|speak to)|(?:switch|transfer|connect)(?: me)? to|call(?: on)?|bring in|give the floor to|share with|передай для|(?:я )?хочу (?:послушать|услышать|поговорить с)|(?:послушаем|позови|пригласи|подключи|дай слово|переключи(?: меня)? на|переведи(?: меня)? на|соедини(?: меня)? с))\s+/iu;
const NEXT = /^(?:(?:now|please|ну|теперь)[, ]+)?(?:go ahead|you can speak|говори(?:те)?|давай(?:те)?|слушаю|кто первый|следующий)(?:[, ]+please)?[.!?…]*$/iu;
const BACK = /^(?:go |switch |take me |верни(?:сь| меня)? |переключи(?: меня)? )?(?:back|назад)[.!?…]*$/iu;
const CLEAN = /^(?:the |agent |агент(?:а|у|ом)? )| (?:agent|bird|агент(?:а|у|ом)?|please|пожалуйста)$/giu;

export function voiceRoute(raw: string, seats: RoomSeat[], roster: Speaker[], servers: SeatPlace[], home: string | null, scopes: readonly MeetingScope[] = []): FloorRoute | null {
  const text = raw.trim();
  if (NEXT.test(text)) {
    const next = seats.filter((one) => one.handRaised).sort((a, b) => (a.handOrder ?? Infinity) - (b.handOrder ?? Infinity))[0];
    return next ? { to: asTarget(next), question: "" } : null;
  }
  if (BACK.test(text) && seats[1]) return { to: asTarget(seats[1]), question: "" };
  const request = REQUEST.exec(text) ?? /^(?:go ahead|говори(?:те)?|давай(?:те)?)[, ]+/iu.exec(text);
  const rest = text.slice(request?.[0].length ?? 0);
  const parts = rest.split(/\s*(?:[,;:!?…]|\.\s+|\s+[—–]\s+)\s*/u, 1);
  const rawHead = parts[0]!.trim().replace(/[.]+$/u, "").replace(/^the /iu, "");
  const bird = /^(?:bird|птиц[аеуы])\s+/iu.test(rawHead);
  const project = /^(?:project|проект[уа]?)\s+/iu.test(rawHead);
  const head = rawHead.replace(/^(?:project|проект[уа]?|bird|птиц[аеуы]|server|сервер)\s+/iu, "").replace(CLEAN, "").replace(CLEAN, "").trim();
  const addressed = rest.slice(parts[0]!.length).replace(/^[.:,;!?…\s—–]+/u, "").trim();
  const question = NEXT.test(addressed) ? "" : addressed;
  if (!head) return null;
  const spoken = key(head);
  if (!spoken) return null;
  const variants = new Set([spoken]);
  if (request && /[бвгджзклмнпрстфхцчшщ]а$/iu.test(head)) variants.add(spoken.slice(0, -1));
  if (/^г/iu.test(head)) variants.add("h" + spoken.slice(1));
  const matches = (name: string) => variants.has(key(name));
  const byServer = !project && !bird ? servers.filter((one) => matches(one.name)) : [];
  if (byServer.length === 1) return { to: { environment: byServer[0]!.name }, question };
  const error = /\p{Script=Cyrillic}/u.test(text) ? "Уточни имя агента и сервер." : "Please name the bird and its server.";
  if (byServer.length > 1) return { error };
  const projects = scopes.filter((s) => s.kind === "project" && [s.name, s.name + " on " + s.environment, s.name + " на " + s.environment].some(matches));
  if (!request && !addressed && !bird && !projects.length) return null;
  const candidates = new Map<string, Speaker>();
  for (const one of [...roster, ...seats]) {
    const place = one.environment?.name ?? home ?? "";
    if ([one.agentId, one.name].some((n) => [n, n + " on " + place, n + " на " + place, place + "/" + n].some(matches))) candidates.set(identity(one), one);
  }
  if (project || (!bird && projects.length && (!!request || !addressed || !candidates.size))) {
    if (projects.length !== 1) return { error: projects.length ? "Several projects match. Please name the server." : "I could not find that project." };
    const scope = projects[0]!;
    if (scope.error || !scope.agentId) return { error: scope.error ?? error };
    return { to: scope.local || !scope.environment ? { agentId: scope.agentId } : { environment: scope.environment, agentId: scope.agentId }, question };
  }
  if (candidates.size === 1 && !byServer.length) return { to: asTarget([...candidates.values()][0]!), question };
  if (!request && !bird && candidates.size === 0 && !byServer.length) return null;
  return { error };
}
