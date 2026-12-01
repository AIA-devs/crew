import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { calls } from "../callSession.ts";
import { duration } from "../time.ts";
import { useNow } from "../useNow.ts";
import { cls } from "../util.ts";
import { recorder, useRecorder } from "../voiceRecorder.ts";
import { ArrowUpIcon, CloseIcon, MicIcon, PhoneIcon } from "./icons.tsx";

const drafts = new Map<string, string>();
let focusHandled = 0;
const BARS = 90;

function isEditable(node: EventTarget | null): boolean {
  if (node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) return true;
  if (node instanceof HTMLInputElement) return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"].includes(node.type);
  return node instanceof HTMLElement && node.isContentEditable;
}

export function RecTimer({ since }: { since: number | null }) {
  const now = useNow(250);
  return <span className="rec-time">{since === null ? "0:00" : duration(now - since)}</span>;
}

export function LevelBars({ active, count = BARS }: { active: boolean; count?: number }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const bars = Array.from(el.children) as HTMLElement[];
    const reset = () => {
      for (const b of bars) {
        b.style.height = "";
        b.classList.remove("on");
      }
    };
    if (!active) {
      reset();
      return;
    }
    const heights: number[] = bars.map(() => 0);
    const off = recorder.subscribeLevel((level) => {
      heights.shift();
      heights.push(Math.max(3, Math.round(3 + level * 21)));
      for (let i = 0; i < bars.length; i++) {
        const h = heights[i];
        bars[i].style.height = h ? `${h}px` : "";
        bars[i].classList.toggle("on", h > 0);
      }
    });
    return () => {
      off();
      reset();
    };
  }, [active]);
  return (
    <div className="levels" ref={box} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  );
}

export function Composer({
  agentId,
  agentName,
  showCall,
  callDisabled,
  focusRequest,
  onSend,
  onVoice,
  onCall
}: {
  agentId: string;
  agentName: string;
  showCall: boolean;
  callDisabled: boolean;
  focusRequest: number;
  onSend: (text: string) => void;
  onVoice: (data: ArrayBuffer, mime: string) => void;
  onCall: (from: Element | null) => void;
}) {
  const [text, setTextState] = useState(() => drafts.get(agentId) ?? "");
  const rec = useRecorder();
  const session = useSyncExternalStore(calls.subscribe, calls.getState);
  const ta = useRef<HTMLTextAreaElement>(null);
  const owner = `composer:${agentId}`;
  const mine = rec?.owner === owner ? rec : null;
  const voiceRef = useRef(onVoice);
  voiceRef.current = onVoice;

  const setText = (v: string) => {
    drafts.set(agentId, v);
    setTextState(v);
  };

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  useEffect(() => () => recorder.cancel(owner), [owner]);

  useEffect(() => {
    const usable = (): HTMLTextAreaElement | null => {
      const el = ta.current;
      if (!el || el.closest("[inert]") || el.getClientRects().length === 0) return null;
      return el;
    };
    const focusEnd = (el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    };
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || (e.code !== "KeyV" && e.key.toLowerCase() !== "v")) return;
      if (isEditable(document.activeElement)) return;
      const el = usable();
      if (el) focusEnd(el);
    };
    const paste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || isEditable(e.target) || isEditable(document.activeElement)) return;
      const el = usable();
      const pasted = e.clipboardData?.getData("text/plain") ?? "";
      if (!el || !pasted) return;
      e.preventDefault();
      focusEnd(el);
      if (!document.execCommand("insertText", false, pasted)) setText(el.value + pasted);
    };
    window.addEventListener("keydown", key, true);
    document.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("paste", paste);
    };
  }, [agentId]);

  useEffect(() => {
    if (focusRequest <= focusHandled) return;
    focusHandled = focusRequest;
    ta.current?.focus();
  }, [focusRequest]);

  const send = () => {
    const t = text.trim();
    if (!t) return;
    onSend(t);
    setText("");
    ta.current?.focus();
  };

  const stopRec = async () => {
    const out = await recorder.stop(owner);
    if (out) voiceRef.current(out.data, out.mime);
  };

  const startRec = () => {
    void recorder.start(owner, () => void stopRec());
  };

  const hasText = text.trim().length > 0;
  const phone = !showCall;

  const micButton = (
    <button
      type="button"
      className={cls("round-btn", phone ? "mic-btn soft" : "mic-btn")}
      onClick={startRec}
      disabled={!!session || !!mine}
      aria-label="Record a voice message"
      title="Record a voice message"
      tabIndex={hasText || mine ? -1 : 0}
    >
      <MicIcon size={20} strokeWidth={phone ? 2 : 1.8} />
    </button>
  );
  const sendButton = (
    <button type="button" className="round-btn send-btn" onClick={send} aria-label="Send" title="Send (Enter)" tabIndex={hasText && !mine ? 0 : -1}>
      <ArrowUpIcon size={18} />
    </button>
  );

  return (
    <div className="composer-wrap">
      <div className={cls("composer", mine && "is-recording", hasText && "has-text", phone && "composer-phone")} data-state={mine ? "rec" : hasText ? "text" : "empty"}>
        <div className="field">
          <div className="lay lay-empty" inert={!!mine}>
            <textarea
              ref={ta}
              className="composer-input"
              rows={1}
              value={text}
              placeholder={phone ? "Message" : `Message ${agentName}`}
              aria-label={`Message ${agentName}`}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            {!phone && (
              <span className="swap">
                {micButton}
                {sendButton}
              </span>
            )}
          </div>
          <div className="lay lay-rec recording" role="status" aria-hidden={!mine} inert={!mine}>
            <button type="button" className="round-btn cancel-btn" onClick={() => recorder.cancel(owner)} aria-label="Cancel recording" title="Cancel">
              <CloseIcon size={16} />
            </button>
            <span className="rec-dot" aria-hidden="true" />
            <RecTimer since={mine?.since ?? null} />
            {mine?.since === null && <span className="rec-hint">Turning on the microphone…</span>}
            <LevelBars active={!!mine && mine.since !== null} />
            <button type="button" className="round-btn send-btn" onClick={() => void stopRec()} disabled={!mine || mine.since === null} aria-label="Send voice message" title="Send voice message">
              <ArrowUpIcon size={18} />
            </button>
          </div>
        </div>
        {phone && (
          <span className="swap swap-out">
            {micButton}
            {sendButton}
          </span>
        )}
        {showCall && (
          <button
            type="button"
            className="call-btn"
            onClick={(e) => onCall(e.currentTarget)}
            disabled={callDisabled || !!rec}
            aria-label={`Call ${agentName}`}
            title={rec ? "Finish the voice message first" : `Call ${agentName}`}
          >
            <PhoneIcon size={20} />
          </button>
        )}
      </div>
    </div>
  );
}
