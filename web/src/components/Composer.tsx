import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { calls } from "../callSession.ts";
import { duration } from "../time.ts";
import { useNow } from "../useNow.ts";
import { cls } from "../util.ts";
import { recorder, useRecorder } from "../voiceRecorder.ts";
import { CloseIcon, MicIcon, PhoneIcon, SendIcon } from "./icons.tsx";

const drafts = new Map<string, string>();

export function RecTimer({ since }: { since: number | null }) {
  const now = useNow(250);
  return <span className="rec-time">{since === null ? "0:00" : duration(now - since)}</span>;
}

export function Composer({
  agentId,
  agentName,
  callDisabled,
  onSend,
  onVoice,
  onCall
}: {
  agentId: string;
  agentName: string;
  callDisabled: boolean;
  onSend: (text: string) => void;
  onVoice: (data: ArrayBuffer, mime: string) => void;
  onCall: () => void;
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
  }, [text, mine]);

  useEffect(() => () => recorder.cancel(owner), [owner]);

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

  return (
    <div className={cls("composer", mine && "is-recording")}>
      {mine ? (
        <div className="recording" role="status">
          <button type="button" className="icon-btn" onClick={() => recorder.cancel(owner)} aria-label="Отменить запись" title="Отменить">
            <CloseIcon />
          </button>
          <span className="rec-dot" aria-hidden="true" />
          <RecTimer since={mine.since} />
          <span className="rec-hint">{mine.since === null ? "Включаю микрофон…" : "Идёт запись · нажми ещё раз, чтобы отправить"}</span>
        </div>
      ) : (
        <textarea
          ref={ta}
          className="composer-input"
          rows={1}
          value={text}
          placeholder={`Сообщение для ${agentName}`}
          aria-label={`Сообщение для ${agentName}`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
      )}
      {hasText && !mine ? (
        <button type="button" className="action-btn send-btn" onClick={send} aria-label="Отправить" title="Отправить (Enter)">
          <SendIcon />
        </button>
      ) : (
        <button
          type="button"
          className={cls("action-btn mic-btn", mine && "is-recording")}
          onClick={mine ? () => void stopRec() : startRec}
          disabled={!!session || (!!mine && mine.since === null)}
          aria-label={mine ? "Отправить голосовое" : "Записать голосовое"}
          title={mine ? "Отправить голосовое" : "Записать голосовое"}
        >
          {mine ? <SendIcon /> : <MicIcon />}
        </button>
      )}
      <button
        type="button"
        className="call-btn"
        onClick={onCall}
        disabled={callDisabled || !!rec}
        aria-label={`Позвонить ${agentName}`}
        title={rec ? "Сначала закончи запись голосового" : `Позвонить ${agentName}`}
      >
        <PhoneIcon />
      </button>
    </div>
  );
}
