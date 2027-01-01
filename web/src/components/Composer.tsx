import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { addFiles, clearDrafts, type Draft, draftsOf, draftsStatus, readyAttachments, removeDraft, retryDraft, setFileSink, sizeLabel, useDrafts } from "../attachments.ts";
import { browsingOnly } from "../environments.ts";
import { calls } from "../callSession.ts";
import { duration } from "../time.ts";
import { useNow } from "../useNow.ts";
import { clearReply, useReply } from "../reply.ts";
import { toast } from "../toast.ts";
import type { Attachment, ReplyRef } from "../types.ts";
import { cls } from "../util.ts";
import { recorder, useRecorder } from "../voiceRecorder.ts";
import { ArrowUpIcon, CloseIcon, FileIcon, MicIcon, PaperclipIcon, PhoneIcon, RefreshIcon, ReplyIcon } from "./icons.tsx";

const drafts = new Map<string, string>();
let focusHandled = 0;
const BARS = 90;
const FOCUS_TAKES_ENTER = "input, textarea, select, button, a[href], [contenteditable]:not([contenteditable=false]), [role=button]";

export function RecTimer({ since }: { since: number | null }) {
  const now = useNow(250);
  return <span className="rec-time">{since === null ? "0:00" : duration(now - since)}</span>;
}

export function useEnterSends(active: boolean, send: () => void): void {
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.isComposing || e.defaultPrevented) return;
      const el = document.activeElement;
      if (el instanceof HTMLElement && el !== document.body && !el.closest("[inert]") && el.matches(FOCUS_TAKES_ENTER)) return;
      e.preventDefault();
      sendRef.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active]);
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

const UPLOAD_FAILED = "Some attachments didn’t upload. Retry or remove them.";

type Waiting = { kind: "text" } | { kind: "voice"; data: ArrayBuffer; mime: string; reply: ReplyRef | null };

function DraftTile({ agentId, draft }: { agentId: string; draft: Draft }) {
  const busy = draft.state === "preparing" || draft.state === "uploading";
  const image = !!draft.preview && draft.mime.startsWith("image/");
  return (
    <div role="listitem" className={cls("att-draft", image ? "is-image" : "is-file", `is-${draft.state}`)} data-draft={draft.state} title={draft.error ? `${draft.name}: ${draft.error}` : draft.name}>
      {image ? (
        <img src={draft.preview!} alt={draft.name} draggable={false} />
      ) : (
        <span className="att-draft-file">
          <FileIcon size={18} />
          <span className="att-draft-text">
            <span className="att-draft-name">{draft.name}</span>
            <span className="att-draft-size">{draft.state === "failed" ? (draft.error ?? "Failed") : sizeLabel(draft.size)}</span>
          </span>
        </span>
      )}
      {busy && (
        <span className="att-progress" role="progressbar" aria-label={`Uploading ${draft.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(draft.progress * 100)}>
          <i style={{ transform: `scaleX(${Math.max(0.04, draft.progress)})` }} />
        </span>
      )}
      {draft.state === "failed" && (
        <button type="button" className="att-retry" onClick={() => retryDraft(agentId, draft.key)} aria-label={`Retry ${draft.name}`} title={draft.error ?? "Retry"}>
          <RefreshIcon size={16} />
        </button>
      )}
      <button type="button" className="att-remove" onClick={() => removeDraft(agentId, draft.key)} aria-label={`Remove ${draft.name}`} title="Remove">
        <CloseIcon size={12} strokeWidth={2.4} />
      </button>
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
  onSend: (text: string, replyTo: ReplyRef | null, attachments: Attachment[]) => void;
  onVoice: (data: ArrayBuffer, mime: string, replyTo: ReplyRef | null, attachments: Attachment[]) => void;
  onCall: (from: Element | null) => void;
}) {
  const reply = useReply(agentId);
  const replyRef = useRef(reply);
  replyRef.current = reply;
  const [text, setTextState] = useState(() => drafts.get(agentId) ?? "");
  const rec = useRecorder();
  const session = useSyncExternalStore(calls.subscribe, calls.getState);
  const ta = useRef<HTMLTextAreaElement>(null);
  const owner = `composer:${agentId}`;
  const mine = rec?.owner === owner ? rec : null;
  const voiceRef = useRef(onVoice);
  voiceRef.current = onVoice;
  const picker = useRef<HTMLInputElement>(null);
  const attached = useDrafts(agentId);
  const status = draftsStatus(attached);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;

  const setText = (v: string) => {
    drafts.set(agentId, v);
    setTextState(v);
  };

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    const atEnd = document.activeElement === el && el.selectionEnd === el.value.length;
    const top = el.scrollTop;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
    el.scrollTop = atEnd ? el.scrollHeight : top;
  }, [text]);

  useEffect(() => () => recorder.cancel(owner), [owner]);

  useEffect(
    () => () => {
      const held = waitingRef.current;
      if (held?.kind !== "voice") return;
      const now = draftsOf(agentId);
      voiceRef.current(held.data, held.mime, held.reply, readyAttachments(now));
      clearReply(agentId);
      for (const d of now) if (d.state === "ready") removeDraft(agentId, d.key);
      if (now.some((d) => d.state !== "ready")) toast("The voice message went without the files still uploading");
    },
    [agentId]
  );

  useEffect(
    () =>
      setFileSink((files) => {
        if (addFiles(agentId, files) > 0) ta.current?.focus();
      }),
    [agentId]
  );

  useEffect(() => {
    if (reply) ta.current?.focus();
  }, [reply?.id]);

  useEffect(() => {
    if (focusRequest <= focusHandled) return;
    focusHandled = focusRequest;
    ta.current?.focus();
  }, [focusRequest]);

  const deliverText = () => {
    const t = text.trim();
    const files = readyAttachments(attached);
    if (!t && files.length === 0) return;
    onSend(t, reply, files);
    clearReply(agentId);
    clearDrafts(agentId);
    setText("");
    ta.current?.focus();
  };

  const deliverVoice = (data: ArrayBuffer, mime: string, replyTo: ReplyRef | null) => {
    const now = draftsOf(agentId);
    voiceRef.current(data, mime, replyTo, readyAttachments(now));
    clearReply(agentId);
    if (draftsStatus(now) === "failed") {
      for (const d of now) if (d.state === "ready") removeDraft(agentId, d.key);
      toast(UPLOAD_FAILED);
    } else clearDrafts(agentId);
  };

  const send = () => {
    if (waiting || (!text.trim() && attached.length === 0)) return;
    if (status === "busy") {
      setWaiting({ kind: "text" });
      return;
    }
    if (status === "failed") {
      toast(UPLOAD_FAILED);
      return;
    }
    deliverText();
  };

  useEffect(() => {
    if (!waiting || status === "busy") return;
    setWaiting(null);
    if (waiting.kind === "voice") {
      deliverVoice(waiting.data, waiting.mime, waiting.reply);
      return;
    }
    if (status === "failed") {
      toast(UPLOAD_FAILED);
      return;
    }
    deliverText();
  }, [waiting, status]);

  const stopRec = async () => {
    const out = await recorder.stop(owner);
    if (!out) return;
    if (draftsStatus(draftsOf(agentId)) === "busy") {
      setWaiting({ kind: "voice", data: out.data, mime: out.mime, reply: replyRef.current });
      return;
    }
    deliverVoice(out.data, out.mime, replyRef.current);
  };

  const startRec = () => {
    void recorder.start(owner, () => void stopRec());
  };

  useEnterSends(!!mine && mine.since !== null, () => void stopRec());

  const hasText = text.trim().length > 0;
  const filesOnly = !hasText && attached.length > 0;
  const canSend = hasText || filesOnly;
  const phone = !showCall;
  const attachButton = (
    <button
      type="button"
      className="round-btn attach-btn"
      onClick={() => picker.current?.click()}
      disabled={!!mine}
      aria-label="Attach files"
      title="Attach files"
    >
      <PaperclipIcon size={phone ? 22 : 20} strokeWidth={phone ? 2 : 1.8} />
    </button>
  );

  const micButton = (
    <button
      type="button"
      className={cls("round-btn", phone ? "mic-btn soft" : "mic-btn")}
      onClick={startRec}
      disabled={browsingOnly || !!session || !!mine || !!waiting}
      aria-label="Record a voice message"
      title="Record a voice message"
      tabIndex={hasText || mine ? -1 : 0}
    >
      <MicIcon size={20} strokeWidth={phone ? 2 : 1.8} />
    </button>
  );
  const sendButton = (
    <button
      type="button"
      className={cls("round-btn send-btn", waiting && "is-waiting")}
      onClick={send}
      aria-label={waiting ? "Sending when the attachments are uploaded" : "Send"}
      aria-busy={!!waiting}
      title={waiting ? "Waiting for the upload" : "Send (Enter)"}
      tabIndex={canSend && !mine ? 0 : -1}
    >
      <ArrowUpIcon size={18} />
    </button>
  );

  return (
    <div className="composer-wrap">
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          if (addFiles(agentId, files) > 0) ta.current?.focus();
        }}
      />
      <div className={cls("composer", mine && "is-recording", hasText && "has-text", filesOnly && "files-only", phone && "composer-phone")} data-state={mine ? "rec" : hasText ? "text" : filesOnly ? "files" : "empty"}>
        <div className={cls("field", reply && "has-reply", attached.length > 0 && "has-attachments")}>
          {reply && (
            <div className="reply-bar" data-reply={reply.id}>
              <ReplyIcon size={18} className="reply-bar-icon" />
              <div className="quote-body">
                <span className="quote-who">{reply.role === "agent" ? `Reply to ${agentName}` : "Reply to yourself"}</span>
                <span className="quote-text">
                  {reply.via === "voice" && <MicIcon size={12} strokeWidth={2} />}
                  {reply.text}
                </span>
              </div>
              <button type="button" className="icon-btn small" onClick={() => clearReply(agentId)} aria-label="Cancel reply" title="Cancel reply (Esc)">
                <CloseIcon size={16} />
              </button>
            </div>
          )}
          {attached.length > 0 && (
            <div className="attach-strip" role="list" aria-label="Attachments">
              {attached.map((d) => (
                <DraftTile key={d.key} agentId={agentId} draft={d} />
              ))}
            </div>
          )}
          <div className="lay lay-empty" inert={!!mine}>
            {attachButton}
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
                } else if (e.key === "Escape" && reply && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  clearReply(agentId);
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
