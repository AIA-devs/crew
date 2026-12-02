import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MAX_SPEECH_RATE, MIN_SPEECH_RATE } from "../audio/stretch.ts";
import { attachmentLabel, attachmentsOf } from "../attachments.ts";
import { client, type ConnState } from "../client.ts";
import { setPrefs, usePref, type LeftPanel, type Theme } from "../prefs.ts";
import { duration, listTime } from "../time.ts";
import type { AgentView, Message } from "../types.ts";
import { toast } from "../toast.ts";
import { useNow } from "../useNow.ts";
import { agentDot, attentionOf, cls, count, isPendingSecret, plainText, prefersReducedMotion, secretSummary, type Dot } from "../util.ts";
import { previews } from "../voicePreview.ts";
import { Avatar, CrewLogo } from "./Avatar.tsx";
import { RateSample } from "./VoicePicker.tsx";
import { ChevronRightIcon, MicIcon, MonitorIcon, MoonIcon, PanelLeftIcon, PhoneIcon, SettingsIcon, SunIcon } from "./icons.tsx";

const CONN_LABEL: Record<ConnState, string> = { open: "Connected", connecting: "Connecting…", closed: "Offline" };

export const DOT_LABEL: Record<Dot, string> = {
  wait: "waiting for you",
  work: "working",
  quiet: "idle",
  call: "in a call",
  error: "error",
  refresh: "refreshing memory"
};

export function ConnIndicator({ conn }: { conn: ConnState }) {
  return (
    <span className={cls("conn", `conn-${conn}`)} role="status" aria-live="polite" data-conn={conn}>
      <span className="conn-dot" aria-hidden="true" />
      <span className="conn-label">{CONN_LABEL[conn]}</span>
    </span>
  );
}

export function Counter({ value, tone, label }: { value: number; tone: "wait" | "quiet"; label: string }) {
  const [shown, setShown] = useState(value);
  const [anim, setAnim] = useState<"" | "in" | "pop" | "out">("");
  const [popKey, setPopKey] = useState(0);
  const prev = useRef(value);
  useEffect(() => {
    const before = prev.current;
    prev.current = value;
    if (before === value) return;
    if (prefersReducedMotion()) {
      setShown(value);
      setAnim("");
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (before <= 0 && value > 0) {
      setShown(value);
      setAnim("in");
      setPopKey((k) => k + 1);
    } else if (value <= 0) {
      setAnim("out");
      timer = setTimeout(() => {
        setShown(0);
        setAnim("");
      }, 180);
    } else {
      setAnim("pop");
      setPopKey((k) => k + 1);
      timer = setTimeout(() => setShown(value), 90);
    }
    return () => clearTimeout(timer);
  }, [value]);
  if (shown <= 0) return null;
  return (
    <span key={popKey} className={cls("badge", `badge-${tone}`, anim && `is-${anim}`)} role="img" aria-label={label} onAnimationEnd={() => setAnim((a) => (a === "out" ? a : ""))}>
      {shown}
    </span>
  );
}

function lastVisible(messages: Message[]): Message | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === "text" && m.body?.via === "call") continue;
    return m;
  }
  return null;
}

function previewOf(m: Message | null, agentName: string): { text: string; at: string | null } {
  if (!m) return { text: "", at: null };
  const b = m.body ?? {};
  if (m.kind === "question") return { text: plainText(String(b.question ?? "")), at: m.createdAt };
  if (m.kind === "secret") return { text: secretSummary(b), at: m.createdAt };
  if (m.kind === "call") {
    const status = b.status === "missed" ? "Missed call" : b.status === "declined" ? "Declined call" : b.direction === "in" ? "Outgoing call" : "Incoming call";
    return { text: status, at: m.createdAt };
  }
  if (m.kind === "notice" || m.role === "system") return { text: String(b.text ?? ""), at: m.createdAt };
  const text = plainText(String(b.text ?? ""));
  if (m.role === "andrei") return { text: b.via === "voice" ? `You: voice message` : `You: ${text || attachmentLabel(attachmentsOf(b))}`, at: m.createdAt };
  return { text: text || agentName, at: m.createdAt };
}

function CallTimer({ since }: { since: number }) {
  const now = useNow(1000);
  return <>{duration(now - since)}</>;
}

function AgentRow({
  agent,
  messages,
  selected,
  inCall,
  callSince,
  ringing,
  rail,
  phone,
  onSelect,
  now
}: {
  agent: AgentView;
  messages: Message[];
  selected: boolean;
  inCall: boolean;
  callSince: number | null;
  ringing: boolean;
  rail: boolean;
  phone: boolean;
  onSelect: (id: string) => void;
  now: number;
}) {
  const attention = attentionOf(agent);
  const dot = agentDot(agent, inCall || ringing);
  const openQuestion = [...messages].reverse().find((m) => (m.kind === "question" && m.body?.status === "open") || isPendingSecret(m));
  const last = lastVisible(messages);
  const preview = openQuestion ? previewOf(openQuestion, agent.name) : previewOf(last, agent.name);
  const lastAt = last?.createdAt ?? preview.at;
  const counterValue = attention > 0 ? attention : agent.unread;
  const counterTone = attention > 0 ? "wait" : "quiet";
  const counterLabel = attention > 0 ? `${attention} ${attention === 1 ? "needs" : "need"} you` : `${agent.unread} unread`;
  const ringCall = ringing ? [...messages].reverse().find((m) => m.kind === "call" && m.body?.status === "ringing") : undefined;
  let line: ReactNode;
  if (inCall && callSince !== null) {
    line = (
      <span className="contact-preview is-call">
        <PhoneIcon size={13} strokeWidth={2.2} />
        <CallTimer since={callSince} />
      </span>
    );
  } else if (ringing) {
    line = (
      <span className="contact-preview is-ring">
        <PhoneIcon size={13} strokeWidth={2.2} />
        <span className="contact-preview-text">{ringCall?.body?.reason || "is calling you"}</span>
      </span>
    );
  } else {
    line = (
      <span className="contact-preview">
        {preview.text === "You: voice message" && <MicIcon size={13} />}
        <span className="contact-preview-text">{preview.text || "No messages yet"}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cls("contact", selected && "is-selected", ringing && "is-ringing")}
      onClick={() => onSelect(agent.id)}
      aria-current={selected ? "page" : undefined}
      aria-label={rail ? `${agent.name}, ${DOT_LABEL[dot]}${counterValue > 0 ? `, ${counterLabel}` : ""}` : undefined}
      title={rail ? agent.name : undefined}
      data-agent={agent.id}
      data-dot={dot}
    >
      <span className="contact-avatar">
        <Avatar id={agent.id} name={agent.name} size={phone ? 52 : 44} />
        <span className={cls("dot", `dot-${dot}`)} role="img" aria-label={DOT_LABEL[dot]} />
      </span>
      <span className="contact-main">
        <span className="contact-top">
          <span className="contact-name">{agent.name}</span>
          <span className="contact-time">{listTime(lastAt, now)}</span>
        </span>
        <span className="contact-bottom">{line}</span>
      </span>
      <span className="counter-slot">
        <Counter value={counterValue} tone={counterTone} label={counterLabel} />
      </span>
    </button>
  );
}

const THEMES: { value: Theme; label: string; icon: ReactNode }[] = [
  { value: "system", label: "Auto", icon: <MonitorIcon size={15} /> },
  { value: "light", label: "Light", icon: <SunIcon size={15} /> },
  { value: "dark", label: "Dark", icon: <MoonIcon size={15} /> }
];

const RATE_STEP = 0.1;
const RATE_SEND_MS = 150;

function rateLabel(rate: number): string {
  const tenths = Math.round(rate * 10) / 10;
  return `${Math.abs(tenths - rate) < 0.001 ? tenths.toFixed(1) : String(Math.round(rate * 100) / 100)}×`;
}

function SpeechSpeed({ agentId }: { agentId: string | null }) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const id = useId();
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<number | null>(null);
  const rate = draft ?? state.speechRate;
  const agent = state.agents.find((a) => a.id === agentId) ?? state.agents[0] ?? null;
  const voice = state.voices.find((v) => v.id === agent?.voiceId) ?? null;

  useEffect(() => {
    if (draft !== null && Math.abs(draft - state.speechRate) < 0.001) setDraft(null);
  }, [draft, state.speechRate]);

  const flush = (): boolean => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const value = pending.current;
    pending.current = null;
    if (value === null || client.setSpeechRate(value)) return true;
    toast("No connection to the server");
    return false;
  };

  useEffect(() => () => void flush(), []);

  const change = (value: number) => {
    if (!Number.isFinite(value)) return;
    previews.stop();
    setDraft(value);
    pending.current = value;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!flush()) setDraft(null);
    }, RATE_SEND_MS);
  };

  const fill = ((rate - MIN_SPEECH_RATE) / (MAX_SPEECH_RATE - MIN_SPEECH_RATE)) * 100;
  return (
    <div className="settings-group">
      <div className="settings-row">
        <label className="settings-label" htmlFor={id}>
          Speech speed
        </label>
        <span className="settings-value" aria-hidden="true">
          {rateLabel(rate)}
        </span>
      </div>
      <div className="speed-row">
        <input
          id={id}
          className="speed-range"
          type="range"
          min={MIN_SPEECH_RATE}
          max={MAX_SPEECH_RATE}
          step={RATE_STEP}
          value={rate}
          onChange={(e) => change(Number(e.currentTarget.value))}
          aria-valuetext={rateLabel(rate)}
          style={{ "--fill": `${fill}%` } as CSSProperties}
        />
        {voice && <RateSample voice={voice} rate={rate} label={`Play a sample at ${rateLabel(rate)}`} />}
      </div>
    </div>
  );
}

type Placement = "above" | "right" | "below";

function placeMenu(button: HTMLElement): { placement: Placement; style: CSSProperties } {
  const r = button.getBoundingClientRect();
  const gap = 8;
  const rail = button.closest(".sidebar-rail");
  if (rail) return { placement: "right", style: { left: rail.getBoundingClientRect().right + gap, bottom: Math.max(gap, window.innerHeight - r.bottom) } };
  if (button.closest(".phone-top")) return { placement: "below", style: { top: r.bottom + 6, right: Math.max(gap, window.innerWidth - r.right) } };
  return { placement: "above", style: { bottom: window.innerHeight - r.top + gap, right: Math.max(gap, window.innerWidth - r.right) } };
}

export function SettingsButton({ className, agentId = null }: { className?: string; agentId?: string | null }) {
  const theme = usePref("theme");
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ placement: Placement; style: CSSProperties } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !button.current) {
      setPlace(null);
      return;
    }
    const update = () => button.current && setPlace(placeMenu(button.current));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || menu.current?.contains(t)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <div className={cls("settings", open && "is-open", className)} ref={box}>
      <button type="button" ref={button} className="icon-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="dialog" aria-label="Settings" title="Settings">
        <SettingsIcon size={18} />
      </button>
      {open &&
        place &&
        createPortal(
          <div ref={menu} className={cls("settings-menu", `from-${place.placement}`)} style={place.style} role="dialog" aria-label="Settings">
            <div className="settings-group">
              <span className="settings-label">Theme</span>
              <div className="segmented" role="radiogroup" aria-label="Theme">
                {THEMES.map((t) => (
                  <button key={t.value} type="button" role="radio" aria-checked={theme === t.value} className={cls(theme === t.value && "is-on")} onClick={() => setPrefs({ theme: t.value })}>
                    {t.icon}
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
            <SpeechSpeed agentId={agentId} />
          </div>,
          document.body
        )}
    </div>
  );
}

export function Sidebar({
  agents,
  messages,
  ready,
  selectedId,
  callAgentId,
  callSince,
  ringingIds,
  conn,
  mode,
  onSelect,
  now
}: {
  agents: AgentView[];
  messages: Record<string, Message[]>;
  ready: boolean;
  selectedId: string | null;
  callAgentId: string | null;
  callSince: number | null;
  ringingIds: Set<string>;
  conn: ConnState;
  mode: LeftPanel | "phone";
  onSelect: (id: string) => void;
  now: number;
}) {
  const phone = mode === "phone";
  const rail = mode === "rail";
  const waiting = agents.reduce((n, a) => n + attentionOf(a), 0);
  const firstWaiting = agents.find((a) => attentionOf(a) > 0);
  const onlyQuestions = agents.every((a) => attentionOf(a) === (a.openQuestions || 0));
  const list = (
    <nav className="contacts" aria-label="Agents">
      {agents.map((a) => (
        <AgentRow
          key={a.id}
          agent={a}
          messages={messages[a.id] ?? []}
          selected={a.id === selectedId}
          inCall={a.id === callAgentId}
          callSince={a.id === callAgentId ? callSince : null}
          ringing={ringingIds.has(a.id) && a.id !== callAgentId}
          rail={rail}
          phone={phone}
          onSelect={onSelect}
          now={now}
        />
      ))}
      {!ready && <p className="contacts-empty">Loading…</p>}
      {ready && agents.length === 0 && <p className="contacts-empty">No agents yet</p>}
    </nav>
  );

  if (phone) {
    return (
      <aside className="sidebar sidebar-phone" aria-label="Crew">
        <div className="phone-top">
          <ConnIndicator conn={conn} />
          <SettingsButton agentId={selectedId} />
        </div>
        <h1 className="phone-title">
          <CrewLogo kind="lockup" height={34} />
        </h1>
        {waiting > 0 && firstWaiting && (
          <button type="button" className="waiting-row" onClick={() => onSelect(firstWaiting.id)}>
            <span className="waiting-dot" aria-hidden="true" />
            <span className="waiting-text">{onlyQuestions ? count(waiting, "open question") : `${waiting} waiting for you`}</span>
            <ChevronRightIcon size={18} strokeWidth={2.2} />
          </button>
        )}
        {list}
      </aside>
    );
  }

  return (
    <aside className={cls("left", "sidebar", `sidebar-${mode}`)} aria-label="Agents panel" inert={mode === "hidden"}>
      <div className="left-inner">
        <header className="sidebar-head">
          <span className="brand">
            <CrewLogo kind="lockup" height={28} className="brand-lockup" />
            <CrewLogo kind="mark" height={30} className="brand-mark" />
          </span>
          <button type="button" className="icon-btn collapse-btn" onClick={() => setPrefs({ left: "rail" })} aria-label="Collapse to avatars" title="Collapse to avatars" tabIndex={rail ? -1 : 0}>
            <PanelLeftIcon size={18} />
          </button>
        </header>
        {list}
        <footer className="sidebar-foot">
          <ConnIndicator conn={conn} />
          <SettingsButton agentId={selectedId} />
          <button type="button" className="icon-btn expand-btn" onClick={() => setPrefs({ left: "open" })} aria-label="Expand agents panel" title="Expand agents panel" tabIndex={rail ? 0 : -1}>
            <PanelLeftIcon size={18} />
          </button>
        </footer>
      </div>
    </aside>
  );
}
