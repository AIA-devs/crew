import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { client } from "../client.ts";
import { cls } from "../util.ts";
import { ArrowUpIcon } from "./icons.tsx";

const MAX_CHARS = 2000;

export function CallText({ agentId, callId, name, floorVersion }: { agentId: string; callId: string | null; name: string; floorVersion?: number }) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);

  useEffect(
    () =>
      client.on("ack", (clientId, _callId, err) => {
        if (clientId !== pendingRef.current) return;
        pendingRef.current = null;
        setPending(null);
        if (err) setError(err);
      }),
    []
  );

  const stuck = pending ? (state.outbox.find((o) => o.clientId === pending)?.failed ?? false) : false;
  const ready = !!callId && state.conn === "open";
  const clean = text.trim();

  const submit = () => {
    if (!clean || !callId || !ready) return;
    const floor = client.getState().calls[callId]?.floor;
    if (floor?.pendingSpeaker || floor?.pendingVersion != null || floor?.floorVersion !== floorVersion) return;
    const id = client.sendCallText(agentId, callId, clean);
    pendingRef.current = id;
    setPending(id);
    setError(null);
    setText("");
  };

  const note = error ?? (stuck ? "Not delivered yet: waiting for the connection." : null);
  return (
    <form
      className={cls("call-text", pending && "is-pending")}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="call-text-box">
        <input
          className="call-text-input"
          type="text"
          value={text}
          maxLength={MAX_CHARS}
          onChange={(e) => {
            setText(e.currentTarget.value);
            if (error) setError(null);
          }}
          placeholder={callId ? `Type to ${name}` : "Connecting…"}
          aria-label={`Type a message to ${name} in the call`}
          enterKeyHint="send"
          autoComplete="off"
          disabled={!callId}
        />
        <button type="submit" className="call-text-send" disabled={!clean || !ready} aria-label="Send in the call" title="Send (Enter)">
          <ArrowUpIcon size={16} />
        </button>
      </div>
      {note && (
        <p className="call-text-note" role="alert">
          {note}
        </p>
      )}
    </form>
  );
}
