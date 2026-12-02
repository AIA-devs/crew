import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { client } from "../client.ts";
import { toast } from "../toast.ts";
import type { AgentView } from "../types.ts";
import { cls } from "../util.ts";
import { PinIcon, PinOffIcon } from "./icons.tsx";

const CONFIRM_MS = 6000;
export const NAME_MAX = 32;
export const PERSONA_MAX = 1500;
const COUNT_FROM = 1200;

type Profile = { alias: string | null; persona: string | null };

function clean(text: string): string | null {
  const t = text.trim();
  return t ? t : null;
}

export function ProfileCard({ agent, phone }: { agent: AgentView; phone: boolean }) {
  const alias = agent.alias ?? null;
  const persona = agent.persona ?? null;
  const project = agent.projectName || agent.name;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Profile | null>(null);
  const [refocus, setRefocus] = useState(0);
  const edit = useRef<HTMLButtonElement>(null);
  const nameField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setEditing(false);
    setPending(null);
  }, [agent.id]);

  useEffect(() => {
    if (editing) nameField.current?.focus({ preventScroll: true });
  }, [editing]);

  useEffect(() => {
    if (refocus) edit.current?.focus({ preventScroll: true });
  }, [refocus]);

  useEffect(() => {
    if (!pending || pending.alias !== alias || pending.persona !== persona) return;
    setPending(null);
    setEditing(false);
    setRefocus((n) => n + 1);
  }, [alias, persona, pending]);

  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => {
      setPending(null);
      toast("The name and character didn’t change. Try again.");
    }, CONFIRM_MS);
    return () => clearTimeout(t);
  }, [pending]);

  const open = () => {
    setName(alias ?? "");
    setText(persona ?? "");
    setEditing(true);
  };

  const close = () => {
    setPending(null);
    setEditing(false);
    setRefocus((n) => n + 1);
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const next = { alias: clean(name), persona: clean(text) };
    if (next.alias === alias && next.persona === persona) {
      close();
      return;
    }
    if (!client.setProfile(agent.id, next.alias, next.persona)) {
      toast("No connection to the server");
      return;
    }
    setPending(next);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  if (editing) {
    return (
      <form className={cls("profile-card", "profile-form", phone ? "is-phone" : "panel-card")} onSubmit={save} onKeyDown={onKey} aria-label={`Name and character of ${agent.name}`} aria-busy={!!pending}>
        {!phone && <span className="panel-card-label">Name and character</span>}
        <label className="pf-field">
          <span className="pf-field-label">Name</span>
          <input
            ref={nameField}
            type="text"
            className="pf-field-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={NAME_MAX}
            placeholder={project}
            readOnly={!!pending}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="pf-field">
          <span className="pf-field-label">Character</span>
          <textarea
            className="pf-field-input pf-field-area"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={PERSONA_MAX}
            rows={phone ? 5 : 4}
            placeholder="A few traits, for fun: how it talks, what it’s like"
            readOnly={!!pending}
          />
          {text.length >= COUNT_FROM && (
            <span className={cls("pf-field-count", text.length >= PERSONA_MAX && "is-full")} aria-live="polite">
              {text.length} / {PERSONA_MAX}
            </span>
          )}
        </label>
        <div className="profile-actions">
          <button type="button" className="form-btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className={cls("form-btn", "primary", pending && "is-pending")} disabled={!!pending}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className={cls("profile-card", phone ? "is-phone" : "panel-card")}>
      <div className="profile-head">
        {!phone && <span className="panel-card-label">Name and character</span>}
        <button type="button" ref={edit} className="voice-change profile-edit" onClick={open} aria-label={`Edit the name and character of ${agent.name}`}>
          Edit
        </button>
      </div>
      <span className="profile-name">{agent.name}</span>
      {alias && <span className="profile-project">{project}</span>}
      <p className={cls("profile-persona", !persona && "is-empty")} title={persona ?? undefined}>
        {persona ?? "No character set"}
      </p>
    </div>
  );
}

export function PinTile({ agent }: { agent: AgentView }) {
  const pinned = !!agent.pinnedAt;
  const [pending, setPending] = useState<boolean | null>(null);
  useEffect(() => {
    if (pending !== null && pending === pinned) setPending(null);
  }, [pinned, pending]);
  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => {
      setPending(null);
      toast(pinned ? "Couldn’t unpin the chat. Try again." : "Couldn’t pin the chat. Try again.");
    }, CONFIRM_MS);
    return () => clearTimeout(t);
  }, [pending]);
  useEffect(() => setPending(null), [agent.id]);
  const shown = pending ?? pinned;
  const toggle = () => {
    if (pending !== null) return;
    if (!client.setPinned(agent.id, !pinned)) {
      toast("No connection to the server");
      return;
    }
    setPending(!pinned);
  };
  return (
    <button type="button" className={cls("info-tile", "pin-tile", shown && "is-on", pending !== null && "is-pending")} onClick={toggle} data-pinned={pinned ? "1" : "0"} aria-busy={pending !== null || undefined}>
      {shown ? <PinOffIcon size={22} strokeWidth={2} /> : <PinIcon size={22} strokeWidth={2} />}
      <span>{shown ? "Unpin" : "Pin"}</span>
    </button>
  );
}
