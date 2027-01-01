import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { attachmentsOf, durationLabel, fileUrl, isAudio, isInlineImage, sizeLabel } from "../attachments.ts";
import type { Session } from "../callSession.ts";
import type { Outgoing } from "../client.ts";
import { linkify, Markdown } from "../markdown.tsx";
import { captionAuthor } from "../meeting.ts";
import { clock, dayKey, dayLabel, duration, parseTime } from "../time.ts";
import { useMissedMoves } from "../missedMoves.ts";
import { setReply } from "../reply.ts";
import { messageTick, outgoingTick, type Tick as TickState } from "../ticks.ts";
import { toast } from "../toast.ts";
import { callFromBody, transferNotice } from "../transfer.ts";
import type { ActivityKind, AgentView, Attachment, CallView, Message, Phase, ReplyRef, TextBody } from "../types.ts";
import { cls, prefersReducedMotion, t3Link } from "../util.ts";
import { ActivityTag, activityOf } from "./Activity.tsx";
import { Avatar } from "./Avatar.tsx";
import { AlertIcon, ChevronDownIcon, FileIcon, MicIcon, PhoneIcon, PhoneInIcon, PhoneOutIcon, ReplyIcon, SparkleIcon, WaveIcon } from "./icons.tsx";
import { openImage } from "./Lightbox.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { SecretCard } from "./SecretCard.tsx";
import { Tick } from "./Tick.tsx";

const PHASE_WORD: Record<Phase, string> = { listening: "is listening", thinking: "is thinking", speaking: "is speaking" };

function callTitle(c: CallView): string {
  if (c.status === "active" || c.status === "ringing") return c.status === "ringing" ? (c.direction === "in" ? "Calling…" : "Ringing") : "Call in progress";
  if (c.status === "missed") return "Missed call";
  if (c.status === "declined") return "Declined call";
  return c.direction === "in" ? "Outgoing call" : "Incoming call";
}

function callStatus(c: CallView, now: number): string {
  const start = parseTime(c.startedAt);
  switch (c.status) {
    case "ringing":
      return "ringing…";
    case "active":
      return start !== null ? duration(now - start) : "now";
    case "missed":
    case "declined":
      return clock(c.startedAt);
    default: {
      const end = parseTime(c.endedAt) ?? (start !== null ? now : null);
      return start !== null && end !== null ? duration(end - start) : "ended";
    }
  }
}

function CallRow({ message, call, agentName, phase, now, enter }: { message: Message; call: CallView; agentName: string; phase: Phase | undefined; now: number; enter: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const live = call.status === "active" || call.status === "ringing";
  const liveNow = useLiveNow(live, now);
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [open]);
  const mine = call.direction === "in";
  const expandable = call.transcript.length > 0 || !!call.reason;
  const bad = call.status === "missed" || call.status === "declined";
  const active = call.floor?.activeSpeaker;
  const speaker = active ? [active.name, active.environment?.name].filter(Boolean).join(" · ") : agentName;
  const extra = live ? (phase ? `${speaker} ${PHASE_WORD[phase]}` : "") : bad ? (call.reason ?? "") : call.transcript.length > 0 ? "transcript" : "";
  return (
    <div className={cls("row", mine && !bad ? "row-me" : "row-agent", enter)} data-message={message.id}>
      <div ref={box} className={cls("callrow", `callrow-${call.status}`, open && "is-open", live && "is-live")} data-call={call.id}>
        <button type="button" className="callrow-head" onClick={() => expandable && setOpen((v) => !v)} aria-expanded={expandable ? open : undefined} disabled={!expandable}>
          <span className={cls("callrow-icon", bad && "is-bad")}>{live ? <PhoneIcon size={18} /> : mine ? <PhoneOutIcon size={18} /> : <PhoneInIcon size={18} />}</span>
          <span className="callrow-text">
            <span className="callrow-label">{callTitle(call)}</span>
            <span className="callrow-meta">
              <span className="callrow-status">{callStatus(call, liveNow)}</span>
              {extra && <span className="callrow-extra"> · {extra}</span>}
            </span>
          </span>
          {expandable && <ChevronDownIcon size={16} className="callrow-chev" />}
        </button>
        <div className="callrow-body-wrap" aria-hidden={!open}>
          {open && (
            <div className="callrow-body">
              {call.reason && (
                <p className="callrow-reason">
                  <span>Reason:</span> {call.reason}
                </p>
              )}
              {call.transcript.map((l, i) => (
                <p key={i} className={cls("tline", `tline-${l.who}`)}>
                  <span className="tline-who">{captionAuthor(l, agentName)}</span>
                  <span className="tline-text">{l.text}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function useLiveNow(live: boolean, now: number): number {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live]);
  return live ? Math.max(tick, now) : now;
}

export function NoticeBody({ text, link, keyPrefix }: { text: string; link: string | null; keyPrefix: string }) {
  return (
    <>
      {link !== null ? <AlertIcon size={12} strokeWidth={2} /> : <SparkleIcon size={12} />}
      <span className="notice-text">{linkify(text, keyPrefix)}</span>
      {link && (
        <a className="notice-btn" href={link} target="_blank" rel="noopener noreferrer">
          Open in T3
        </a>
      )}
    </>
  );
}

function Notice({ message, enter }: { message: Message; enter: string }) {
  const link = t3Link(message);
  const missed = useMissedMoves();
  return (
    <div className={cls("notice", link !== null && "notice-t3", enter)} data-message={message.id}>
      <NoticeBody text={transferNotice(message.body, missed)} link={link} keyPrefix={`n${message.id}`} />
    </div>
  );
}

const WAVE = [6, 10, 14, 8, 18, 22, 12, 16, 24, 20, 10, 14, 26, 18, 12, 8, 16, 22, 14, 10, 18, 12, 8, 14, 20, 16, 10, 6, 12, 8, 14, 10];

function wave(seed: string, n: number): number[] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const shift = h % WAVE.length;
  return Array.from({ length: n }, (_, i) => WAVE[(i + shift) % WAVE.length]);
}

function VoiceHead({ seed, label, open, onToggle }: { seed: string; label: ReactNode; open?: boolean; onToggle?: () => void }) {
  return (
    <span className="voice-head">
      <span className="voice-icon" aria-hidden="true">
        <MicIcon size={16} strokeWidth={2} />
      </span>
      <span className="voice-wave" aria-hidden="true">
        {wave(seed, 28).map((h, i) => (
          <i key={i} style={{ height: h }} />
        ))}
      </span>
      <span className="via">{label}</span>
      {onToggle && (
        <button type="button" className={cls("voice-chev", open && "is-open")} onClick={onToggle} aria-expanded={open} aria-label={open ? "Hide transcript" : "Show transcript"}>
          <ChevronDownIcon size={16} />
        </button>
      )}
    </span>
  );
}

function useClipped(text: string, active: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const check = () => setClipped(el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, active]);
  return { ref, clipped };
}

const SWIPE_REPLY = 56;
const SWIPE_MAX = 80;

function useSwipeReply(onReply: () => void) {
  const start = useRef<{ id: number; x: number; y: number; dx: number; horizontal: boolean | null } | null>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const hint = useRef<HTMLSpanElement>(null);
  const paint = (dx: number, settle: boolean) => {
    const el = bubble.current;
    if (el) {
      el.style.transition = settle ? "transform 200ms var(--ease-standard)" : "none";
      el.style.transform = dx ? `translateX(${dx}px)` : "";
    }
    const h = hint.current;
    if (h) {
      h.style.opacity = String(Math.min(1, -dx / SWIPE_REPLY));
      h.classList.toggle("is-armed", -dx >= SWIPE_REPLY);
    }
  };
  const end = () => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    paint(0, true);
    if (s.horizontal && -s.dx >= SWIPE_REPLY) onReply();
  };
  return {
    bubble,
    hint,
    handlers: {
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.pointerType !== "touch" || !e.isPrimary) return;
        start.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, horizontal: null };
      },
      onPointerMove: (e: ReactPointerEvent) => {
        const s = start.current;
        if (!s || s.id !== e.pointerId) return;
        const dx = e.clientX - s.x;
        const dy = e.clientY - s.y;
        if (s.horizontal === null) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
          s.horizontal = Math.abs(dx) > Math.abs(dy) && dx < 0;
          if (!s.horizontal) {
            start.current = null;
            return;
          }
        }
        s.dx = Math.max(-SWIPE_MAX, Math.min(0, dx));
        paint(s.dx, false);
      },
      onPointerUp: end,
      onPointerCancel: end
    }
  };
}

function imageBox(a: Attachment): CSSProperties {
  return { aspectRatio: `${a.width ?? 1} / ${a.height ?? 1}` };
}

export function Attachments({ list }: { list: Attachment[] }) {
  if (list.length === 0) return null;
  const images = list.filter(isInlineImage);
  const files = list.filter((a) => !isInlineImage(a));
  return (
    <div className="atts">
      {images.length > 0 && (
        <div className={cls("att-images", images.length > 1 && "is-grid")}>
          {images.map((a) => (
            <button key={a.id} type="button" className="att-img" style={images.length > 1 ? undefined : imageBox(a)} onClick={() => openImage(fileUrl(a.id), a.name)} aria-label={`Open image ${a.name}`} data-attachment={a.id}>
              <img src={fileUrl(a.id)} alt={a.name} decoding="async" draggable={false} />
            </button>
          ))}
        </div>
      )}
      {files.map((a) =>
        isAudio(a) ? (
          <AudioFile key={a.id} a={a} />
        ) : (
          <a key={a.id} className="att-file" href={fileUrl(a.id)} target="_blank" rel="noopener noreferrer" data-attachment={a.id} title={a.name}>
            <span className="att-file-icon" aria-hidden="true">
              <FileIcon size={18} />
            </span>
            <span className="att-file-text">
              <span className="att-file-name">{a.name}</span>
              <span className="att-file-size">{sizeLabel(a.size)}</span>
            </span>
          </a>
        ),
      )}
    </div>
  );
}

function AudioFile({ a }: { a: Attachment }) {
  const t = a.transcript;
  const facts = [a.duration ? durationLabel(a.duration) : null, sizeLabel(a.size)].filter(Boolean).join(" · ");
  return (
    <div className="att-file att-audio" data-attachment={a.id} data-transcript={t?.state ?? "none"} title={a.name}>
      <a className="att-file-icon" href={fileUrl(a.id)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${a.name}`}>
        <WaveIcon size={18} />
      </a>
      <span className="att-file-text">
        <a className="att-file-name" href={fileUrl(a.id)} target="_blank" rel="noopener noreferrer">
          {a.name}
        </a>
        <span className="att-file-size">{facts}</span>
        {t?.state === "pending" && (
          <span className="att-transcript is-pending" role="status">
            <span className="att-spinner" aria-hidden="true" />
            Transcribing…
          </span>
        )}
        {t?.state === "done" && t.id && (
          <a className="att-transcript is-done" href={fileUrl(t.id)} target="_blank" rel="noopener noreferrer">
            <FileIcon size={12} strokeWidth={2} />
            Transcript{typeof t.words === "number" ? ` · ${t.words.toLocaleString("en-US")} words` : ""}
          </a>
        )}
        {(t?.state === "failed" || t?.state === "skipped") && (
          <span className="att-transcript is-failed">
            <AlertIcon size={12} strokeWidth={2} />
            {t.error || "Transcription failed."}
          </span>
        )}
      </span>
    </div>
  );
}

function Quote({ reply, agentName, onJump }: { reply: ReplyRef; agentName: string; onJump: (id: number) => void }) {
  return (
    <button type="button" className="quote" data-quote={reply.id} onClick={() => onJump(reply.id)} title="Show the original message">
      <span className="quote-who">{reply.role === "agent" ? agentName : "You"}</span>
      <span className="quote-text">
        {reply.via === "voice" && <MicIcon size={12} strokeWidth={2} />}
        {reply.text}
      </span>
    </button>
  );
}

function TextBubble({ message, agentName, tick, enter, onJump }: { message: Message; agentName: string; tick: TickState | null; enter: string; onJump: (id: number) => void }) {
  const b = (message.body ?? { text: "" }) as TextBody;
  const mine = message.role === "andrei";
  const voice = b.via === "voice";
  const atts = attachmentsOf(b);
  const mediaOnly = !voice && !b.text && !b.replyTo && atts.length > 0 && atts.every(isInlineImage);
  const images = atts.some(isInlineImage);
  const reply = () => setReply(message.agentId, message);
  const swipe = useSwipeReply(reply);
  const [open, setOpen] = useState(false);
  const transcript = useClipped(b.text ?? "", voice && !open);
  const long = voice && transcript.clipped;
  return (
    <div
      className={cls("row", mine ? "row-me" : "row-agent", enter)}
      data-message={message.id}
      {...swipe.handlers}
      onMouseDown={(e) => {
        if (e.detail === 2) e.preventDefault();
      }}
      onDoubleClick={(e) => {
        if ((e.target as Element).closest("a, button")) return;
        window.getSelection()?.removeAllRanges();
        reply();
      }}
    >
      <span className="swipe-hint" ref={swipe.hint} aria-hidden="true">
        <ReplyIcon size={18} />
      </span>
      <div ref={swipe.bubble} className={cls("bubble", mine ? "bubble-me" : "bubble-agent", voice && "bubble-voice", atts.length > 0 && "has-atts", images && "has-images", mediaOnly && "is-media")} title={clock(message.createdAt)}>
        {b.replyTo && <Quote reply={b.replyTo} agentName={agentName} onJump={onJump} />}
        {voice && <VoiceHead seed={String(message.id)} label="Voice" open={open} onToggle={long ? () => setOpen((v) => !v) : undefined} />}
        <Attachments list={atts} />
        {voice ? (
          b.text && (
            <div
              className={cls("plain voice-text", tick && "has-tick", long && !open && "is-more")}
              onClick={
                long && !open
                  ? (e) => {
                      if (e.detail <= 1) setOpen(true);
                    }
                  : undefined
              }
            >
              {open ? (
                <>
                  {`«${b.text}»`}
                  {tick && <Tick state={tick} />}
                </>
              ) : (
                <>
                  {tick && <Tick state={tick} />}
                  <span ref={transcript.ref} className="voice-line">{`«${b.text}»`}</span>
                </>
              )}
            </div>
          )
        ) : mine ? (
          b.text && (
            <div className={cls("plain", tick && "has-tick")}>
              {b.text}
              {tick && <Tick state={tick} />}
            </div>
          )
        ) : (
          (b.text || atts.length === 0) && <Markdown text={b.text ?? ""} />
        )}
        {tick && !b.text && <Tick state={tick} className={mediaOnly ? "is-over" : "is-own-line"} />}
        <time className="meta sr-only" dateTime={message.createdAt}>
          {clock(message.createdAt)}
        </time>
      </div>
    </div>
  );
}

function pendingStatus(item: Outgoing, online: boolean): string | null {
  if (item.ackedAt !== null) return item.kind === "voice" ? "recognizing…" : null;
  if (item.sentAt === null && !online) return "waiting for connection…";
  return item.kind === "voice" ? "sending…" : null;
}

function PendingBubble({ item, agentName, online, onRetry, onJump, enter }: { item: Outgoing; agentName: string; online: boolean; onRetry: (clientId: string) => void; onJump: (id: number) => void; enter: string }) {
  const text = item.kind !== "voice" ? item.text : "";
  const tick = item.failed ? null : outgoingTick(item);
  const status = item.failed ? null : pendingStatus(item, online);
  return (
    <div className={cls("row row-me", enter)} data-pending={item.clientId} data-state={item.failed ? "failed" : item.ackedAt !== null ? "acked" : "sending"}>
      <div className={cls("bubble bubble-me is-pending", item.failed && "is-failed", item.kind === "voice" && "bubble-voice", !!item.attachments?.length && "has-atts", !!item.attachments?.some(isInlineImage) && "has-images")}>
        {item.replyTo && <Quote reply={item.replyTo} agentName={agentName} onJump={onJump} />}
        {item.kind === "voice" && <VoiceHead seed={item.clientId} label="Voice" />}
        <Attachments list={item.attachments ?? []} />
        {text && (
          <div className={cls("plain", tick && !status && "has-tick")}>
            {text}
            {tick && !status && <Tick state={tick} />}
          </div>
        )}
        {item.failed ? (
          <span className="meta meta-failed" role="alert">
            {item.error ? `not delivered: ${item.error}` : "not delivered"} ·{" "}
            <button type="button" className="link-btn" onClick={() => onRetry(item.clientId)}>
              Retry
            </button>
          </span>
        ) : status ? (
          <span className="meta has-tick">
            {status}
            {tick && <Tick state={tick} />}
          </span>
        ) : (
          !text && tick && <Tick state={tick} className="is-own-line" />
        )}
      </div>
    </div>
  );
}

function Typing({ leaving, activity }: { leaving: boolean; activity: ActivityKind | null }) {
  return (
    <div className={cls("row row-agent typing-row", leaving && "is-leaving")} aria-hidden="true">
      <div className="typing">
        <i />
        <i />
        <i />
      </div>
      <ActivityTag kind={activity} size="typing" />
    </div>
  );
}

const TYPING_WINDOW = 10 * 60 * 1000;

function countsAsUnread(m: Message): boolean {
  return m.role === "agent" && !(m.kind === "text" && m.body?.via === "call");
}

function firstUnread(shown: Message[], readId: number | undefined): number | null {
  if (readId === undefined) return null;
  return shown.find((m) => m.id > readId && countsAsUnread(m))?.id ?? null;
}

function wantsTyping(agent: AgentView, shown: Message[], pending: Outgoing[], inCall: boolean, now: number): boolean {
  if ((!agent.activity && agent.status !== "refreshing") || inCall) return false;
  if (pending.some((p) => !p.failed)) return pending.some((p) => p.ackedAt !== null && p.kind === "text");
  let last: Message | undefined;
  for (let i = shown.length - 1; i >= 0; i--) {
    const m = shown[i];
    if (m.kind === "notice" || m.role === "system") continue;
    last = m;
    break;
  }
  if (!last) return false;
  const answered = (last.kind === "question" && last.body?.status === "answered") || (last.kind === "secret" && (last.body?.status === "saved" || last.body?.status === "declined"));
  const fromAndrei = (last.role === "andrei" && last.kind === "text") || answered;
  if (!fromAndrei) return false;
  const at = parseTime(answered ? (last.body?.answeredAt ?? last.createdAt) : last.createdAt);
  return at !== null && now - at < TYPING_WINDOW;
}

export function MessageList({
  agent,
  messages,
  outbox,
  calls,
  online,
  session,
  phase,
  onAnswer,
  onVoiceAnswer,
  onRetry,
  scrollRequest,
  attentive,
  now
}: {
  agent: AgentView;
  messages: Message[];
  outbox: Outgoing[];
  calls: Record<string, CallView>;
  online: boolean;
  session: Session | null;
  phase: Phase | undefined;
  onAnswer: (questionId: string, value: string) => void;
  onVoiceAnswer: (questionId: string, data: ArrayBuffer, mime: string) => void;
  onRetry: (clientId: string) => void;
  scrollRequest: number;
  attentive: boolean;
  now: number;
}) {
  const pending = outbox.filter((o) => o.kind === "text" || (o.kind === "voice" && !o.questionId));
  const cardPending = (questionId: string): Outgoing | undefined => {
    let found: Outgoing | undefined;
    for (const o of outbox) if (o.questionId === questionId) found = o;
    return found;
  };
  const shown = messages.filter((m) => !(m.kind === "text" && m.body?.via === "call"));
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastAgent = useRef<string | null>(null);
  const seenMax = useRef(0);
  const lastRequest = useRef(scrollRequest);
  const [unseen, setUnseen] = useState<number | null>(null);
  const divider = useRef<{ agentId: string; id: number | null }>({ agentId: "", id: null });
  if (divider.current.agentId !== agent.id) divider.current = { agentId: agent.id, id: agent.unread > 0 ? firstUnread(shown, agent.readMessageId) : null };
  const wasAttentive = useRef(attentive);
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    const regained = attentive && !wasAttentive.current;
    wasAttentive.current = attentive;
    if (!regained || agent.unread <= 0) return;
    const id = firstUnread(shown, agent.readMessageId);
    if (id !== null && id !== divider.current.id) {
      divider.current = { agentId: agent.id, id };
      redraw((n) => n + 1);
    }
  }, [attentive]);
  const last = messages[messages.length - 1];
  const lastSig = last ? `${last.id}:${JSON.stringify(last.body).length}` : "";
  const maxId = shown.reduce((n, m) => Math.max(n, m.id), 0);
  const inCall = !!session && session.agentId === agent.id;
  const typingWanted = wantsTyping(agent, shown, pending, inCall, Date.now());
  const [typingLeaving, setTypingLeaving] = useState(false);
  const [typingShown, setTypingShown] = useState(typingWanted);
  useEffect(() => {
    if (typingWanted) {
      setTypingShown(true);
      setTypingLeaving(false);
      return;
    }
    if (!typingShown) return;
    setTypingLeaving(true);
    const t = setTimeout(() => {
      setTypingShown(false);
      setTypingLeaving(false);
    }, 120);
    return () => clearTimeout(t);
  }, [typingWanted]);

  const born = useRef(new Map<string, number>());
  const armedFor = useRef<string | null>(null);
  const renderAt = performance.now();
  const enter = (key: string, quiet = false): string => {
    if (armedFor.current !== agent.id) return "";
    let at = born.current.get(key);
    if (at === undefined) {
      at = quiet ? -Infinity : renderAt;
      born.current.set(key, at);
    }
    return renderAt - at < 450 ? "msg-enter" : "";
  };

  const topOf = (el: HTMLElement, id: number): number | null => {
    const node = el.querySelector<HTMLElement>(`[data-message="${id}"]`);
    if (!node) return null;
    let top = 0;
    for (let n: HTMLElement | null = node; n && n !== el; n = n.offsetParent as HTMLElement | null) top += n.offsetTop;
    return top - 12;
  };

  const slidingUntil = useRef(0);
  const slide = () => {
    const box = inner.current;
    if (!box || prefersReducedMotion()) return;
    const fresh = Array.from(box.querySelectorAll<HTMLElement>(":scope > .msg-enter"));
    if (fresh.length === 0) return;
    const h = fresh.reduce((n, el) => n + el.getBoundingClientRect().height + 8, 0);
    if (h <= 0 || h > 600) return;
    slidingUntil.current = performance.now() + 320;
    box.style.transition = "none";
    box.style.transform = `translateY(${h}px)`;
    void box.getBoundingClientRect();
    box.style.transition = "transform 240ms var(--ease-enter)";
    box.style.transform = "";
  };

  useLayoutEffect(() => {
    if (armedFor.current !== agent.id) {
      armedFor.current = agent.id;
      born.current = new Map();
      for (const m of shown) {
        born.current.set(`m${m.id}`, -Infinity);
        born.current.set(`d${dayKey(m.createdAt)}`, -Infinity);
      }
      for (const p of pending) born.current.set(`p${p.clientId}`, -Infinity);
    }
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const bottom = () => el.scrollHeight - el.clientHeight;
    if (lastAgent.current !== agent.id) {
      lastAgent.current = agent.id;
      seenMax.current = maxId;
      lastRequest.current = scrollRequest;
      setUnseen(null);
      const sep = el.querySelector<HTMLElement>("[data-unread-divider]");
      if (sep) {
        let top = 0;
        for (let n: HTMLElement | null = sep; n && n !== el; n = n.offsetParent as HTMLElement | null) top += n.offsetTop;
        el.scrollTop = Math.min(bottom(), Math.max(0, top - 8));
        stick.current = el.scrollTop >= bottom() - 4;
        return;
      }
      stick.current = true;
      el.scrollTop = bottom();
      return;
    }
    const fresh = shown.filter((m) => m.id > seenMax.current);
    seenMax.current = Math.max(seenMax.current, maxId);
    if (lastRequest.current !== scrollRequest) {
      lastRequest.current = scrollRequest;
      stick.current = true;
      setUnseen(null);
      el.scrollTop = bottom();
      slide();
      return;
    }
    const firstOther = fresh.find((m) => m.role !== "andrei");
    if (firstOther) {
      if (!stick.current) {
        setUnseen((u) => u ?? firstOther.id);
        return;
      }
      const top = topOf(el, firstOther.id);
      const target = top === null ? bottom() : Math.min(bottom(), Math.max(0, top));
      el.scrollTop = target;
      stick.current = el.scrollTop >= bottom() - 4;
      if (stick.current) slide();
      return;
    }
    if (stick.current) {
      el.scrollTop = bottom();
      slide();
    }
  }, [agent.id, maxId, lastSig, pending.length, scrollRequest, typingShown]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const next = el.clientHeight;
      if (next !== height && stick.current) el.scrollTop = el.scrollHeight - next;
      height = next;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = ref.current;
    if (!el || performance.now() < slidingUntil.current) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    stick.current = atBottom;
    if (atBottom && unseen !== null) setUnseen(null);
  };

  const jump = () => {
    const el = ref.current;
    if (!el || unseen === null) return;
    const top = topOf(el, unseen);
    setUnseen(null);
    if (top === null) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    el.scrollTop = Math.max(0, top);
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  const jumpTo = (id: number) => {
    const el = ref.current;
    const node = el?.querySelector<HTMLElement>(`[data-message="${id}"]`);
    if (!el || !node) {
      toast("The original message is no longer in this chat");
      return;
    }
    node.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    for (const old of el.querySelectorAll(".is-flash")) old.classList.remove("is-flash");
    void node.offsetWidth;
    node.classList.add("is-flash");
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => node.classList.remove("is-flash"), 1600);
  };

  const items: ReactNode[] = [];
  let lastDay = "";
  for (const m of shown) {
    const dk = dayKey(m.createdAt);
    if (dk !== lastDay) {
      lastDay = dk;
      items.push(
        <div key={`d${dk}`} className={cls("day-sep", enter(`d${dk}`))}>
          <span>{dayLabel(m.createdAt, now)}</span>
        </div>
      );
    }
    if (m.id === divider.current.id) {
      items.push(
        <div key="unread" className="unread-sep" data-unread-divider="" role="separator" aria-label="Unread messages">
          <span>Unread messages</span>
        </div>
      );
    }
    const key = `m${m.id}`;
    const quiet = m.role === "andrei" && typeof m.body?.clientId === "string";
    if (m.kind === "notice" || m.role === "system") {
      items.push(<Notice key={m.id} message={m} enter={enter(key)} />);
    } else if (m.kind === "question") {
      items.push(
        <div key={m.id} className={cls("row row-card", enter(key))} data-message={m.id}>
          <QuestionCard
            message={m}
            agentName={agent.name}
            pending={cardPending(m.body?.questionId)}
            tick={messageTick(m, agent)}
            online={online}
            onAnswer={(v) => onAnswer(m.body.questionId, v)}
            onVoice={(data, mime) => onVoiceAnswer(m.body.questionId, data, mime)}
            onRetry={onRetry}
          />
        </div>
      );
    } else if (m.kind === "secret") {
      items.push(
        <div key={m.id} className={cls("row row-card", enter(key))} data-message={m.id}>
          <SecretCard message={m} agentName={agent.name} online={online} />
        </div>
      );
    } else if (m.kind === "call") {
      const fromBody = callFromBody(m);
      const c = fromBody ? (calls[fromBody.id] ?? fromBody) : null;
      if (c) items.push(<CallRow key={m.id} message={m} call={c} agentName={agent.name} phase={session?.callId === c.id ? phase : undefined} now={now} enter={enter(key)} />);
    } else {
      items.push(<TextBubble key={m.id} message={m} agentName={agent.name} tick={messageTick(m, agent)} enter={enter(key, quiet)} onJump={jumpTo} />);
    }
  }
  for (const p of pending) items.push(<PendingBubble key={p.clientId} item={p} agentName={agent.name} online={online} onRetry={onRetry} onJump={jumpTo} enter={enter(`p${p.clientId}`)} />);
  if (typingShown) items.push(<Typing key="typing" leaving={typingLeaving} activity={activityOf(agent)} />);

  return (
    <div className="messages-wrap">
      <div className="messages" ref={ref} onScroll={onScroll} role="log" aria-live="polite" aria-label={`Conversation with ${agent.name}`}>
        {shown.length === 0 && pending.length === 0 ? (
          <div className="chat-intro">
            <Avatar id={agent.id} name={agent.name} size={72} />
            <p className="chat-intro-name">{agent.name}</p>
            <p>Nothing here yet. Write, record a voice message or call.</p>
          </div>
        ) : (
          <div className="messages-inner" ref={inner}>
            {items}
          </div>
        )}
      </div>
      <button type="button" className={cls("jump-new", unseen !== null && "is-on")} onClick={jump} aria-label="New messages" tabIndex={unseen !== null ? 0 : -1} aria-hidden={unseen === null}>
        New messages
        <ChevronDownIcon size={16} />
      </button>
    </div>
  );
}
