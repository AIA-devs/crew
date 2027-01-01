import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { birdKey, dialGroup, directoryOf, MEETING_LIMIT, recentMeetings, type Bird, type Choice, type Dial, type Directory } from "../meetingHistory.ts";
import { whenShort } from "../time.ts";
import type { MeetingTarget } from "../types.ts";
import { CloseIcon, RefreshIcon } from "./icons.tsx";

type Props = {
  initial: Bird[];
  online: boolean;
  onClose(): void;
  onStart(host: string, participants: MeetingTarget[]): void;
};

function unavailable(bird: Bird, choices: Map<string, Choice>): string | null {
  const match = choices.get(birdKey(bird));
  if (bird.task || !match) return "Unavailable";
  return match.busy ? "In another call" : null;
}

function title(bird: Bird, birds: Bird[]) {
  const duplicate = birds.some((b) => b.server === bird.server && b.name === bird.name && b.agentId !== bird.agentId);
  return duplicate ? bird.name + " (" + bird.agentId + ")" : bird.name;
}

export function Meetings({ initial, online, onClose, onStart }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [history] = useState(recentMeetings);
  const [selected, setSelected] = useState<Bird[] | null>(initial.length || !history.length ? initial : null);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let disposed = false;
    setDirectory(null);
    setFailed(false);
    void fetch("/api/meetings", { signal: controller.signal, cache: "no-store" }).then(async (res) => {
      if (!res.ok) throw new Error("Directory unavailable");
      const data = await res.json();
      if (!disposed) setDirectory(directoryOf(data.servers, location.origin));
    }).catch(() => {
      if (!disposed) setFailed(true);
    }).finally(() => clearTimeout(timeout));
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [attempt]);

  const choices = new Map((directory ?? []).flatMap((s) => s.birds).map((b) => [birdKey(b), b]));
  const keys = new Set(selected?.map(birdKey));
  const missing = selected?.filter((b) => !choices.has(birdKey(b))) ?? [];
  const edit = (group: Bird[] | null) => {
    setSelected(group);
    scroller.current?.scrollTo(0, 0);
    dialog.current?.focus();
  };
  const dialButton = (dial: Dial | null, label: string, description?: string) => {
    if (dial && "prepare" in dial) return <a className="meeting-primary" aria-describedby={description} href={dial.prepare}>Continue on {dial.server}</a>;
    return <button type="button" className="meeting-primary" aria-describedby={description} disabled={!online || !dial} onClick={() => dial && onStart(dial.host, dial.participants)}>{label}</button>;
  };
  const row = (bird: Bird) => {
    const key = birdKey(bird);
    const checked = keys.has(key);
    const issue = unavailable(bird, choices);
    return (
      <label key={key} className="meeting-option">
        <input type="checkbox" checked={checked} disabled={!checked && (!!issue || keys.size >= MEETING_LIMIT)}
          onChange={() => setSelected(checked ? selected!.filter((b) => birdKey(b) !== key) : [...selected!, bird])} />
        <span>{bird.name} <small>{!bird.task && bird.agentId + " · "}{bird.server}</small></span>
        {issue && <small className="meeting-issue">{issue}</small>}
      </label>
    );
  };
  return (
    <dialog ref={dialog} className="meetings-dialog" aria-labelledby="meetings-title" onCancel={onClose}>
      <header>
        <h2 id="meetings-title">Meetings</h2>
        <button type="button" className="icon-btn" onClick={() => setAttempt((n) => n + 1)} aria-label="Refresh birds" title="Refresh birds">
          <RefreshIcon size={18} />
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close meetings"><CloseIcon size={20} /></button>
      </header>
      <div className="meetings-scroll" ref={scroller}>
        {!online && <p role="status">Reconnecting…</p>}
        {failed ? <p role="alert">Couldn’t load the birds. Refresh to try again.</p> : !directory && <p role="status">Loading birds…</p>}
        {selected ? (
          <>
            <h3>Choose 2 to {MEETING_LIMIT} birds</h3>
            {directory && missing.length > 0 && (
              <section>
                <h4>Remove unavailable birds to continue</h4>
                {missing.map(row)}
              </section>
            )}
            {directory?.map(({ name, birds, unavailable }) => (
              <section key={name}>
                <h4>{name}</h4>
                {birds.length ? birds.map(row) : <p>{unavailable ? "Server unavailable" : "No birds available"}</p>}
              </section>
            ))}
          </>
        ) : (
          <>
            <button type="button" className="meeting-primary" onClick={() => edit([])}>New meeting</button>
            <h3>Recent meetings</h3>
            {history.map(({ id, startedAt, birds }, index) => (
              <section key={id} className="meeting-recent">
                <div id={`meeting-${index}`}>
                  <time dateTime={startedAt}>{whenShort(startedAt, Date.now())}</time>
                  {birds.map((bird) => {
                    const issue = directory && unavailable(bird, choices);
                    return <div key={birdKey(bird)}>{title(bird, birds)} · {bird.server} {issue && <small className="meeting-issue">{issue}</small>}</div>;
                  })}
                </div>
                <div className="meeting-actions">
                  {dialButton(dialGroup(birds, choices), "Call again", `meeting-${index}`)}
                  <button type="button" aria-describedby={`meeting-${index}`} onClick={() => edit(birds)}>Edit</button>
                </div>
              </section>
            ))}
          </>
        )}
      </div>
      {selected && (
        <footer className="meeting-actions">
          {history.length > 0 && <button type="button" onClick={() => edit(null)}>Recents</button>}
          <span role="status">{keys.size} selected</span>
          {dialButton(dialGroup(selected, choices), "Start meeting")}
        </footer>
      )}
    </dialog>
  );
}
