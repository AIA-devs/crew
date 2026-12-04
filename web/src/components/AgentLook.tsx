import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { agentArt } from "../brand/art.ts";
import { sameLook, type Look } from "../brand/bird.ts";
import { client } from "../client.ts";
import { toast } from "../toast.ts";
import type { AgentView } from "../types.ts";
import { cls } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { ArchiveIcon } from "./icons.tsx";
import { lookLabel, LookPicker, LookStage, shuffledLook } from "./LookPicker.tsx";
import { trapTab } from "./NewAgent.tsx";

let confirming = 0;
const listeners = new Set<() => void>();

function setConfirming(delta: number): void {
  confirming += delta;
  for (const fn of listeners) fn();
}

export function useConfirmOpen(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => confirming > 0
  );
}

function startLook(agent: AgentView): Look {
  return agent.look ?? agent.baseLook ?? shuffledLook(null);
}

function currentLabel(agent: AgentView): string {
  if (agent.look) return lookLabel(agent.look);
  if (agentArt(agent.id, "avatar", "idle")) return "Original art";
  return "No look set";
}

export function LookCard({ agent, phone }: { agent: AgentView; phone: boolean }) {
  const [draft, setDraft] = useState<Look | null>(null);
  const [pending, setPending] = useState(false);
  const [refocus, setRefocus] = useState(0);
  const change = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const alive = useRef(true);
  const agentId = useRef(agent.id);
  agentId.current = agent.id;

  useEffect(
    () => () => {
      alive.current = false;
    },
    []
  );

  useEffect(() => {
    setDraft(null);
    setPending(false);
  }, [agent.id]);

  useEffect(() => {
    if (draft && !pending) form.current?.querySelector<HTMLElement>(".look-shuffle")?.focus({ preventScroll: true });
  }, [!!draft]);

  useEffect(() => {
    if (refocus) change.current?.focus({ preventScroll: true });
  }, [refocus]);

  const close = () => {
    setDraft(null);
    setPending(false);
    setRefocus((n) => n + 1);
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!draft || pending) return;
    if (agent.look && sameLook(agent.look, draft)) {
      close();
      return;
    }
    const id = agent.id;
    setPending(true);
    client.setLook(id, draft).then(
      () => {
        if (alive.current && agentId.current === id) close();
      },
      (err: Error) => {
        toast(err.message);
        if (alive.current && agentId.current === id) setPending(false);
      }
    );
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  if (draft) {
    return (
      <form ref={form} className={cls("look-card", "look-form", phone ? "is-phone" : "panel-card")} onSubmit={save} onKeyDown={onKey} aria-label={`Look of ${agent.name}`} aria-busy={pending || undefined}>
        {!phone && <span className="panel-card-label">Look</span>}
        <LookStage look={draft} size={phone ? 120 : 104} disabled={pending} onShuffle={() => setDraft((l) => shuffledLook(l))} />
        <LookPicker look={draft} disabled={pending} onChange={setDraft} />
        <div className="profile-actions">
          <button type="button" className="form-btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className={cls("form-btn", "primary", pending && "is-pending")} disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className={cls("look-card", phone ? "is-phone" : "panel-card")}>
      <Avatar id={agent.id} name={agent.name} size={phone ? 44 : 40} />
      <div className="panel-card-text look-card-text">
        {!phone && <span className="panel-card-label">Look</span>}
        <span className={cls("look-card-main", !agent.look && "is-empty")}>{currentLabel(agent)}</span>
      </div>
      <button type="button" ref={change} className="voice-change look-change" onClick={() => setDraft(startLook(agent))} aria-label={`Change the look of ${agent.name}`}>
        Change
      </button>
    </div>
  );
}

function ConfirmArchive({ agent, phone, onClose }: { agent: AgentView; phone: boolean; onClose: (refocus: boolean) => void }) {
  const [pending, setPending] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  const title = useId();
  const body = useId();

  useLayoutEffect(() => {
    setConfirming(1);
    cancel.current?.focus({ preventScroll: true });
    return () => {
      alive.current = false;
      setConfirming(-1);
    };
  }, []);

  const archive = () => {
    if (pending) return;
    setPending(true);
    client.archiveAgent(agent.id).then(
      () => {
        if (alive.current) onClose(false);
      },
      (err: Error) => {
        toast(err.message);
        if (alive.current) onClose(true);
      }
    );
  };

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
      return;
    }
    trapTab(e, box.current);
  };

  return createPortal(
    <div
      className="memory-layer confirm-layer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose(true);
      }}
    >
      <div ref={box} className={cls("confirm-dialog", phone && "is-phone")} role="alertdialog" aria-modal="true" aria-labelledby={title} aria-describedby={body} onKeyDown={onKey}>
        <h2 className="confirm-title" id={title}>
          Archive {agent.name}?
        </h2>
        <p className="confirm-text" id={body}>
          Its chat, memory, project folder and T3 project stay. You can bring it back from New agent → Archived.
        </p>
        <div className="confirm-actions">
          <button type="button" ref={cancel} className="form-btn" onClick={() => onClose(true)}>
            Cancel
          </button>
          <button type="button" className={cls("form-btn", "danger", pending && "is-pending")} onClick={archive} disabled={pending} aria-busy={pending || undefined}>
            {pending ? "Archiving…" : "Archive"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function ArchiveAgent({ agent, phone }: { agent: AgentView; phone: boolean }) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => setAsking(false), [agent.id]);
  const close = (refocus: boolean) => {
    setAsking(false);
    if (!refocus) return;
    requestAnimationFrame(() => {
      if (button.current && document.contains(button.current)) button.current.focus({ preventScroll: true });
    });
  };
  return (
    <>
      <button type="button" ref={button} className={cls("archive-agent", phone && "is-phone")} onClick={() => setAsking(true)} aria-haspopup="dialog">
        <ArchiveIcon size={phone ? 20 : 16} />
        <span>Archive agent</span>
      </button>
      {asking && <ConfirmArchive agent={agent} phone={phone} onClose={close} />}
    </>
  );
}
