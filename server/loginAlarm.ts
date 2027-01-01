import type { CallControl } from "./actions.ts";
import type { Agents } from "./agents.ts";
import type { Chat } from "./chat.ts";
import { errorText } from "./errors.ts";
import type { LoginAccount, LoginAlarm as Alarm, LoginEntry, Logins } from "./logins.ts";
import type { Store } from "./store.ts";
import { homeLabel } from "./subagents.ts";
import { TEXT } from "./texts.ts";
import { cachedSpeech } from "./voice/cache.ts";
import type { Announcement } from "./voice/call.ts";
import type { VoiceProvider } from "./voice/provider.ts";

export const RING_AGAIN_MS = 5 * 60_000;
export const RINGS = 2;
const LANGUAGE_MESSAGES = 20;

type Language = Announcement["language"];

function subscription(account: LoginAccount): string {
  const name = account.name.replace(/[·|/_]+/g, " ").replace(/\s+/g, " ").trim();
  return /claude/i.test(name) ? name : `Claude ${name}`;
}

export function loginCommand(home: string): string {
  const label = homeLabel(home);
  if (label === "~/.claude") return "claude auth login";
  return `CLAUDE_CONFIG_DIR=${/^[\w~./-]+$/.test(label) ? label : `'${home.replaceAll("'", "'\\''")}'`} claude auth login`;
}

export function loginSpeech(account: LoginAccount, language: Language): string {
  if (language === "ru") return `Слетел вход в ${account.own ? `подписку ${subscription(account)}` : "Claude"}. Войди, пожалуйста, заново. Работа стоит на паузе и продолжится сама, как только войдёшь.`;
  return `The ${account.own ? `login of ${subscription(account)}` : "Claude login"} is lost. Please log in again. Work is paused, and it goes on by itself as soon as you have.`;
}

export function loginMessage(account: LoginAccount, language: Language): string {
  const command = `\`${loginCommand(account.home)}\``;
  if (language === "ru") return `Слетел вход в ${account.own ? `подписку ${subscription(account)}` : "Claude"}. Войди заново: в терминале на сервере выполни ${command}. Работа стоит на паузе и продолжится сама, как только войдёшь; сообщения без ответа не потеряны, агенты ответят на них.`;
  return `The ${account.own ? `login of ${subscription(account)}` : "Claude login"} is lost. Log in again: run ${command} in a terminal on the server. Work is paused and goes on by itself as soon as you have; messages without an answer are kept, and the agents answer them then.`;
}

export type LoginAlarmDeps = {
  logins: Logins;
  store: Store;
  chat: Chat;
  agents: Agents;
  clock(): Date;
  calls(): CallControl;
  voice(): VoiceProvider;
  home: string;
  accounts(): LoginAccount[];
  banner(text: string | null): void;
};

export class LoginAlarm {
  private readonly deps: LoginAlarmDeps;
  private shown: string | null = null;

  constructor(deps: LoginAlarmDeps) {
    this.deps = deps;
  }

  private agent(): string | null {
    const { agents, store } = this.deps;
    const last = (id: string) => store.agent(id)?.last_andrei_at ?? store.lastAndreiAt(id) ?? "";
    const list = agents.list.filter((agent) => !agent.sourceThreadId).map((agent) => agent.id);
    return list.sort((a, b) => last(b).localeCompare(last(a)))[0] ?? null;
  }

  language(): Language {
    const { agents, store } = this.deps;
    const words = agents.list
      .flatMap((agent) => store.recentMessages(agent.id, 100))
      .filter((message) => message.role === "andrei" && message.kind === "text" && /\p{L}/u.test(String(message.body?.text ?? "")))
      .sort((a, b) => a.id - b.id)
      .slice(-LANGUAGE_MESSAGES);
    const cyrillic = words.filter((message) => /\p{Script=Cyrillic}/u.test(String(message.body.text))).length;
    return cyrillic * 2 > words.length ? "ru" : "en";
  }

  private speech(account: LoginAccount): Announcement {
    const language = this.language();
    return { text: loginSpeech(account, language), language };
  }

  async prepare(): Promise<void> {
    const { voice, home, store } = this.deps;
    for (const account of this.deps.accounts()) {
      const { text, language } = this.speech(account);
      try {
        await cachedSpeech(voice(), home, text, language);
      } catch (error) {
        store.addEvent("login-speech-failed", null, { language, error: errorText(error) });
      }
    }
  }

  noticeFor(agentId: string): Announcement | null {
    const { logins, agents } = this.deps;
    if (!logins.watching() || agents.isCodex(agentId)) return null;
    const entry = logins.lostOn(agents.nextInstance(agentId));
    return entry && logins.heldHome(entry.home) ? this.speech(entry) : null;
  }

  wait(agentId: string, instanceId: string): void {
    const entry = this.deps.logins.lostOn(instanceId);
    if (!entry?.alarm || entry.alarm.waiting.includes(agentId)) return;
    this.deps.logins.setAlarm(entry.home, { ...entry.alarm, waiting: [...entry.alarm.waiting, agentId] });
    this.deps.chat.notice(agentId, TEXT.loginLater);
  }

  tick(): void {
    const { logins } = this.deps;
    for (const entry of logins.list()) {
      if (entry.state === "lost") this.raise(entry);
      else if (entry.state === "released" && entry.alarm) this.over(entry, entry.alarm);
    }
    this.showBanner(logins.lost());
  }

  private showBanner(lost: LoginEntry[]): void {
    const names = lost.map((entry) => (entry.own ? subscription(entry) : "Claude"));
    const text = names.length === 0 ? null : names.length > 1 ? TEXT.loginBannerMany(names.join(" and ")) : lost[0]!.own ? TEXT.loginBannerOn(names[0]!) : TEXT.loginBanner;
    if (text === this.shown) return;
    this.shown = text;
    this.deps.banner(text);
  }

  private raise(entry: LoginEntry): void {
    const alarm = entry.alarm ?? this.tell(entry);
    if (!alarm) return;
    const ring = this.ring(entry, alarm);
    if (ring !== alarm.ring) this.deps.logins.setAlarm(entry.home, { ...alarm, ring });
  }

  private tell(entry: LoginEntry): Alarm | null {
    const { chat, store, clock, logins } = this.deps;
    const agentId = this.agent();
    if (agentId === null) return null;
    const message = chat.post(agentId, "agent", "text", { text: loginMessage(entry, this.language()), via: "text", urgent: true });
    const alarm: Alarm = { agentId, messageId: message.id, ring: { callId: null, count: 0, nextAt: clock().toISOString() }, waiting: [] };
    logins.setAlarm(entry.home, alarm);
    store.addEvent("login-alarm", agentId, { messageId: message.id });
    return alarm;
  }

  private ring(entry: LoginEntry, alarm: Alarm): Alarm["ring"] {
    const { ring } = alarm;
    const { store, clock, agents } = this.deps;
    if (ring.callId !== null) {
      const status = store.findCall(ring.callId)?.body?.status;
      if (status === "ringing" || status === "active") return ring;
      const again = status === "missed" && ring.count < RINGS;
      return { callId: null, count: ring.count, nextAt: again ? new Date(clock().getTime() + RING_AGAIN_MS).toISOString() : null };
    }
    if (ring.nextAt === null || Date.parse(ring.nextAt) > clock().getTime()) return ring;
    const agentId = agents.has(alarm.agentId) ? alarm.agentId : this.agent();
    if (agentId === null) return ring;
    const call = this.deps.calls().announce?.(agentId, this.speech(entry)) ?? null;
    if (!call) return ring;
    store.addEvent("login-call", agentId, { callId: call.id, count: ring.count + 1, status: call.status });
    return { callId: call.id, count: ring.count + 1, nextAt: null };
  }

  private over(entry: LoginEntry, alarm: Alarm): void {
    const { logins, chat, agents, calls } = this.deps;
    logins.setAlarm(entry.home, null);
    if (alarm.ring.callId !== null) calls().withdraw?.(alarm.ring.callId);
    if (agents.has(alarm.agentId)) chat.notice(alarm.agentId, entry.own ? TEXT.loginBackOn(subscription(entry)) : TEXT.loginBack);
  }
}
