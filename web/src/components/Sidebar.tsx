import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MAX_SPEECH_RATE, MIN_SPEECH_RATE } from "../audio/stretch.ts";
import { attachmentLabel, attachmentsOf } from "../attachments.ts";
import { client, type ConnState } from "../client.ts";
import { browsingOnly, type EnvironmentLink } from "../environments.ts";
import { useMissedMoves } from "../missedMoves.ts";
import { setPrefs, usePref, type LeftPanel, type Theme } from "../prefs.ts";
import { clock, duration, listTime } from "../time.ts";
import { transferNotice } from "../transfer.ts";
import type { AgentView, InboxItem, Message, SleepState, TodoItem, UsageMeter } from "../types.ts";
import { toast } from "../toast.ts";
import { useNow } from "../useNow.ts";
import { agentDot, attentionOf, cls, count, DOT_LABEL, inboxSummary, inboxTone, isPendingSecret, openTodos, plainText, prefersReducedMotion, secretSummary } from "../util.ts";
import { previews } from "../voicePreview.ts";
import { Avatar, CrewLogo } from "./Avatar.tsx";
import { EnvSwitcher } from "./EnvSwitcher.tsx";
import { InboxGlyph } from "./Inbox.tsx";
import { openMemory } from "./Memory.tsx";
import { openNewAgent } from "./NewAgent.tsx";
import { UsageButton } from "./Usage.tsx";
import { RateSample } from "./VoicePicker.tsx";
import { ChevronRightIcon, MicIcon, MonitorIcon, MoonIcon, NotebookIcon, PhoneIcon, PinIcon, PinOffIcon, PlusIcon, SettingsIcon, SunIcon, UsersIcon } from "./icons.tsx";

const CONN_LABEL: Record<ConnState, string> = { open: "Connected", connecting: "Connecting…", closed: "Offline" };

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

function previewOf(m: Message | null, agentName: string, missed: ReadonlySet<string>): { text: string; at: string | null } {
  if (!m) return { text: "", at: null };
  const b = m.body ?? {};
  if (m.kind === "question") return { text: plainText(String(b.question ?? "")), at: m.createdAt };
  if (m.kind === "secret") return { text: secretSummary(b), at: m.createdAt };
  if (m.kind === "call") {
    const status = b.status === "missed" ? "Missed call" : b.status === "declined" ? "Declined call" : b.direction === "in" ? "Outgoing call" : "Incoming call";
    return { text: status, at: m.createdAt };
  }
  if (m.kind === "notice" || m.role === "system") return { text: transferNotice(b, missed), at: m.createdAt };
  const text = plainText(String(b.text ?? ""));
  if (m.role === "andrei") return { text: b.via === "voice" ? `You: voice message` : `You: ${text || attachmentLabel(attachmentsOf(b))}`, at: m.createdAt };
  return { text: text || agentName, at: m.createdAt };
}

function CallTimer({ since }: { since: number }) {
  const now = useNow(1000);
  return <>{duration(now - since)}</>;
}

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;

type RowMenuState = { agentId: string; x: number; y: number; row: HTMLElement; phone: boolean; centered?: boolean };

function AgentRow({
  agent,
  messages,
  selected,
  inCall,
  callSince,
  ringing,
  rail,
  phone,
  menuOpen,
  onSelect,
  onMenu,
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
  menuOpen: boolean;
  onSelect: (id: string) => void;
  onMenu: (menu: RowMenuState) => void;
  now: number;
}) {
  const press = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const fired = useRef(false);
  const pinned = !!agent.pinnedAt;
  useEffect(() => () => clearTimeout(press.current?.timer), []);
  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    fired.current = false;
    cancelPress();
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    const row = e.currentTarget;
    const { clientX: x, clientY: y } = e;
    press.current = {
      id: e.pointerId,
      x,
      y,
      timer: setTimeout(() => {
        press.current = null;
        fired.current = true;
        navigator.vibrate?.(10);
        onMenu({ agentId: agent.id, x, y: row.getBoundingClientRect().bottom, row, phone: true, centered: true });
      }, LONG_PRESS_MS)
    };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (p && e.pointerId === p.id && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) cancelPress();
  };
  const onContextMenu = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (fired.current) return;
    const p = press.current;
    if (p) {
      cancelPress();
      fired.current = true;
      onMenu({ agentId: agent.id, x: p.x, y: e.currentTarget.getBoundingClientRect().bottom, row: e.currentTarget, phone: true, centered: true });
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && (e.clientX !== 0 || e.clientY !== 0);
    onMenu({ agentId: agent.id, x: inside ? e.clientX : r.left + 16, y: inside ? e.clientY : r.bottom - 4, row: e.currentTarget, phone });
  };
  const missed = useMissedMoves();
  const attention = attentionOf(agent);
  const dot = agentDot(agent, inCall || ringing);
  const openQuestion = [...messages].reverse().find((m) => (m.kind === "question" && m.body?.status === "open") || isPendingSecret(m));
  const last = lastVisible(messages);
  const preview = openQuestion ? previewOf(openQuestion, agent.name, missed) : previewOf(last, agent.name, missed);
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
      className={cls("contact", selected && "is-selected", ringing && "is-ringing", menuOpen && "is-menu")}
      onClick={() => {
        if (fired.current) {
          fired.current = false;
          return;
        }
        onSelect(agent.id);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      onContextMenu={onContextMenu}
      aria-current={selected ? "page" : undefined}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      aria-label={rail ? `${agent.name}, ${DOT_LABEL[dot]}${counterValue > 0 ? `, ${counterLabel}` : ""}${pinned ? ", pinned" : ""}` : undefined}
      title={rail ? agent.name : undefined}
      data-agent={agent.id}
      data-dot={dot}
      data-pinned={pinned ? "1" : undefined}
    >
      <span className="contact-avatar">
        <Avatar id={agent.id} name={agent.name} size={phone ? 52 : 44} />
        <span className={cls("dot", `dot-${dot}`)} role="img" aria-label={DOT_LABEL[dot]} />
      </span>
      <span className="contact-main">
        <span className="contact-top">
          <span className="contact-name">{agent.name}</span>
          {pinned && (
            <span className="contact-pin" role="img" aria-label="Pinned" title="Pinned">
              <PinIcon size={phone ? 15 : 13} strokeWidth={2} />
            </span>
          )}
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

function RowMenu({ menu, agent, onClose }: { menu: RowMenuState; agent: AgentView; onClose: (refocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ left: menu.x, top: menu.y });
  const pinned = !!agent.pinnedAt;
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const gap = 8;
    const left = Math.max(gap, Math.min(menu.centered ? menu.x - r.width / 2 : menu.x + 2, window.innerWidth - r.width - gap));
    const below = menu.y + (menu.centered ? 4 : 6);
    const above = menu.centered ? menu.row.getBoundingClientRect().top - r.height - 4 : menu.y - r.height - 6;
    const top = below + r.height + gap > window.innerHeight ? Math.max(gap, above) : below;
    setStyle({ left, top });
    el.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [menu]);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      close.current(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close.current(true);
      } else if (e.key === "Tab") close.current(false);
    };
    const gone = () => close.current(false);
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", gone);
    window.addEventListener("blur", gone);
    document.addEventListener("scroll", gone, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", gone);
      window.removeEventListener("blur", gone);
      document.removeEventListener("scroll", gone, true);
    };
  }, []);

  const toggle = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (!client.setPinned(agent.id, !pinned)) toast("No connection to the server");
    onClose(e.detail === 0);
  };

  return createPortal(
    <div ref={ref} className={cls("settings-menu", "row-menu", menu.phone && "is-phone", menu.centered && "is-centered")} style={style} role="menu" aria-label={agent.name}>
      <button type="button" role="menuitem" className="menu-item" onClick={toggle}>
        {pinned ? <PinOffIcon size={menu.phone ? 20 : 16} /> : <PinIcon size={menu.phone ? 20 : 16} />}
        <span>{pinned ? "Unpin" : "Pin to top"}</span>
      </button>
    </div>,
    document.body
  );
}

function useFlip(list: RefObject<HTMLElement | null>, order: string, mode: string) {
  const tops = useRef<{ mode: string; at: Map<string, number> } | null>(null);
  useLayoutEffect(() => {
    const nav = list.current;
    if (!nav) return;
    const rows = Array.from(nav.querySelectorAll<HTMLElement>(".contact[data-agent]"));
    const next = new Map(rows.map((el) => [el.dataset.agent ?? "", el.offsetTop]));
    const prev = tops.current?.mode === mode ? tops.current.at : null;
    tops.current = { mode, at: next };
    if (!prev || prefersReducedMotion()) return;
    for (const el of rows) {
      const before = prev.get(el.dataset.agent ?? "");
      const after = next.get(el.dataset.agent ?? "");
      if (before === undefined || after === undefined || before === after) continue;
      el.animate([{ transform: `translateY(${before - after}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
  }, [order, mode]);
}

function turnSleepOff(): void {
  if (!client.setSleep(false)) toast("No connection to the server");
}

function SleepPill({ sleep, icon }: { sleep: SleepState; icon: boolean }) {
  if (!sleep) return null;
  const since = clock(sleep.since);
  return (
    <button
      type="button"
      className={cls("sleep-pill", icon && "is-icon")}
      onClick={turnSleepOff}
      aria-label="Sleep mode is on. Turn it off"
      title={`Sleep mode since ${since}: only calls ring. Click to turn it off`}
    >
      <MoonIcon size={icon ? 18 : 14} strokeWidth={2} />
      {!icon && <span className="sleep-pill-label">Sleep mode</span>}
    </button>
  );
}

function SleepSwitch() {
  const sleep = useSyncExternalStore(client.subscribe, () => client.getState().sleep);
  const on = !!sleep;
  const [pending, setPending] = useState<boolean | null>(null);
  const hint = useId();
  const label = useId();
  useEffect(() => setPending(null), [on]);
  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => setPending(null), 4000);
    return () => clearTimeout(t);
  }, [pending]);
  const shown = pending ?? on;
  const flip = () => {
    const next = !shown;
    if (client.setSleep(next)) setPending(next);
    else toast("No connection to the server");
  };
  return (
    <button type="button" role="switch" aria-checked={shown} aria-labelledby={label} aria-describedby={hint} className={cls("switch-row", shown && "is-on", pending !== null && "is-pending")} onClick={flip}>
      <span className="switch-text">
        <span className="switch-label" id={label}>
          <MoonIcon size={14} strokeWidth={2.2} />
          Sleep mode
        </span>
        <span className="switch-hint" id={hint}>
          {on && sleep ? `Only calls ring · since ${clock(sleep.since)}` : "Only calls ring"}
        </span>
      </span>
      <span className="switch" aria-hidden="true">
        <span className="switch-knob" />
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
            <SleepSwitch />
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
            <button
              type="button"
              className="settings-link"
              onClick={() => {
                setOpen(false);
                openMemory(agentId, button.current);
              }}
            >
              <NotebookIcon size={14} strokeWidth={2.2} />
              <span className="settings-link-label">Agent memory</span>
              <ChevronRightIcon size={16} strokeWidth={2} />
            </button>
          </div>,
          document.body
        )}
    </div>
  );
}

function NewAgentButton({ kind }: { kind: "head" | "rail" | "phone" }) {
  return (
    <button
      type="button"
      className={cls("icon-btn", "new-agent-btn", `new-agent-${kind}`, kind === "head" && "small")}
      onClick={(e) => openNewAgent(e.currentTarget)}
      aria-label="New agent"
      title="New agent"
      aria-haspopup="dialog"
    >
      <PlusIcon size={kind === "rail" ? 22 : kind === "phone" ? 22 : 18} />
    </button>
  );
}

function inboxCountLabel(n: number): string {
  return n === 1 ? "1 item waits for you" : `${n} items wait for you`;
}

function InboxRow({ items, todos, selected, rail, onOpen }: { items: InboxItem[]; todos: number; selected: boolean; rail: boolean; onOpen: () => void }) {
  const tone = inboxTone(items);
  const summary = inboxSummary(items, todos);
  const total = items.length + todos;
  const label = total > 0 ? inboxCountLabel(total) : "Nothing waits for you";
  return (
    <div className="inbox-slot">
      <button
        type="button"
        className={cls("inbox-row", selected && "is-selected")}
        onClick={onOpen}
        aria-current={selected ? "page" : undefined}
        aria-label={rail ? `Tasks, ${label}` : undefined}
        title={rail ? "Tasks" : undefined}
        data-tone={tone}
      >
        <span className="contact-avatar">
          <InboxGlyph size={44} />
        </span>
        <span className="contact-main">
          <span className="contact-top">
            <span className="contact-name">Tasks</span>
          </span>
          <span className="contact-bottom">
            <span className="contact-preview">
              <span className="contact-preview-text">{summary}</span>
            </span>
          </span>
        </span>
        <span className="counter-slot">
          <Counter value={total} tone={tone} label={label} />
        </span>
      </button>
    </div>
  );
}

function phoneWaitingText(items: InboxItem[], todos: number): string {
  const n = items.length + todos;
  if (n === 0) return "Nothing waits for you";
  if (items.length === 0) return `${n} to do`;
  if (todos === 0 && items.every((i) => i.kind === "question")) return count(n, "open question");
  if (todos === 0 && items.every((i) => i.kind === "agenda")) return `${n} to discuss`;
  if (todos === 0 && items.every((i) => i.kind === "pr")) return count(n, "pull request");
  return `${n} waiting for you`;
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
  sleep,
  mode,
  inbox,
  todos,
  inboxSelected,
  usage,
  canCreate,
  onSelect,
  onInbox,
  onMeetings,
  onBrowse,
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
  sleep: SleepState;
  mode: LeftPanel | "phone";
  inbox: InboxItem[] | null;
  todos: TodoItem[] | null;
  inboxSelected: boolean;
  usage: UsageMeter[];
  canCreate: boolean;
  onSelect: (id: string) => void;
  onInbox: () => void;
  onMeetings: () => void;
  onBrowse?: (link: EnvironmentLink) => void;
  now: number;
}) {
  const phone = mode === "phone";
  const rail = mode === "rail";
  const meetings = !browsingOnly && (
    <button type="button" className="meetings-entry" onClick={onMeetings} aria-label={onBrowse ? "Meetings, return to call" : "Meetings"} title={onBrowse ? "Return to call" : "Meetings"}>
      <UsersIcon size={20} />
      {!rail && "Meetings"}
    </button>
  );
  const waiting = agents.reduce((n, a) => n + attentionOf(a), 0);
  const firstWaiting = agents.find((a) => attentionOf(a) > 0);
  const todoCount = openTodos(todos);
  const [menu, setMenu] = useState<RowMenuState | null>(null);
  const nav = useRef<HTMLElement>(null);
  useFlip(nav, agents.map((a) => a.id).join(" "), phone ? "phone" : "desktop");
  const menuAgent = menu ? (agents.find((a) => a.id === menu.agentId) ?? null) : null;
  const closeMenu = (refocus: boolean) => {
    const row = menu?.row;
    setMenu(null);
    if (refocus && row && document.contains(row)) row.focus({ preventScroll: true });
  };
  const onlyQuestions = agents.every((a) => attentionOf(a) === (a.openQuestions || 0));
  const list = (
    <nav className="contacts" aria-label="Agents" ref={nav}>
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
          menuOpen={menu?.agentId === a.id}
          onSelect={onSelect}
          onMenu={setMenu}
          now={now}
        />
      ))}
      {rail && canCreate && ready && (
        <span className="rail-new">
          <NewAgentButton kind="rail" />
        </span>
      )}
      {!ready && <p className="contacts-empty">Loading…</p>}
      {ready && agents.length === 0 && <p className="contacts-empty">No agents yet</p>}
      {menu && menuAgent && <RowMenu key={`${menu.agentId}:${menu.x}:${menu.y}`} menu={menu} agent={menuAgent} onClose={closeMenu} />}
    </nav>
  );

  if (phone) {
    return (
      <aside className="sidebar sidebar-phone" aria-label="Crew">
        <div className="phone-top">
          <UsageButton meters={usage} mode="phone" />
          <SleepPill sleep={sleep} icon={false} />
          <ConnIndicator conn={conn} />
          {canCreate && <NewAgentButton kind="phone" />}
          <SettingsButton agentId={selectedId} />
        </div>
        <h1 className="phone-title">
          <CrewLogo kind="lockup" height={26} />
        </h1>
        {meetings}
        <EnvSwitcher kind="phone" onBrowse={onBrowse} />
        {inbox
          ? (
              <button type="button" className={cls("waiting-row", inboxTone(inbox) === "quiet" && "is-quiet")} onClick={onInbox}>
                <span className="waiting-dot" aria-hidden="true" />
                <span className="waiting-text">Tasks · {phoneWaitingText(inbox, todoCount)}</span>
                <ChevronRightIcon size={18} strokeWidth={2.2} />
              </button>
            )
          : waiting > 0 &&
            firstWaiting && (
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
    <aside className={cls("left", "sidebar", `sidebar-${mode}`)} aria-label="Agents panel">
      <div className="left-inner">
        <header className="sidebar-head">
          <span className="brand">
            <CrewLogo kind="lockup" height={21} className="brand-lockup" />
            <CrewLogo kind="mark" height={30} className="brand-mark" />
          </span>
          {canCreate && !rail && <NewAgentButton kind="head" />}
        </header>
        {meetings}
        {!rail && <EnvSwitcher kind="side" onBrowse={onBrowse} />}
        {inbox && <InboxRow items={inbox} todos={todoCount} selected={inboxSelected} rail={rail} onOpen={onInbox} />}
        {list}
        <footer className="sidebar-foot">
          <UsageButton meters={usage} mode={rail ? "rail" : "open"} />
          <SleepPill sleep={sleep} icon={rail} />
          <ConnIndicator conn={conn} />
          <SettingsButton agentId={selectedId} />
        </footer>
      </div>
    </aside>
  );
}
