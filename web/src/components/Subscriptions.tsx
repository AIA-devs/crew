import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { client } from "../client.ts";
import { directInstance, instanceName, limitTitle, readingStatus, routeLines, type BirdChange, type BirdSettings, type SubscriptionAccount, type SubscriptionRequest, type Subscriptions } from "../subscriptions.ts";
import { useNow } from "../useNow.ts";
import { cls, modelLabel } from "../util.ts";
import { CloseIcon, RefreshIcon } from "./icons.tsx";
import "./subscriptions.css";

function timestamp(iso: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return null;
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function Account({ account, birds, now }: { account: SubscriptionAccount; birds: BirdSettings[]; now: number }) {
  const status = readingStatus(account, now);
  const checked = timestamp(account.checkedAt);
  const instances = account.instances.map(({ name, id, enabled, proxy }) => (name === id ? id : `${name} (${id})`) + (proxy ? " · proxy" : "") + (enabled ? "" : " · disabled"));
  if (!account.instances.some((i) => i.name === account.name)) instances.unshift(account.name);
  const current = birds.filter((bird) => directInstance(account, bird.instanceId));
  return (
    <section className="subscription-row">
      <h3>{instances.join(", ")}</h3>
      <p>{account.driver} · {account.plan ?? "Plan unavailable"}</p>
      {status !== "current" && <strong className="subscription-warning">{status === "stale" ? "Stale reading" : "Usage unavailable"}</strong>}
      {account.error && <p>{account.error}</p>}
      {account.limits.map((limit, index) => {
        const reset = timestamp(limit.resetsAt);
        return (
          <div className="subscription-limit" key={index}>
            <div><span>{limitTitle(limit)}</span><strong>{limit.usedPercent}% used</strong></div>
            <p>{reset ? `Resets ${reset}` : "Reset unavailable"}</p>
          </div>
        );
      })}
      {checked && <p>Checked {checked}</p>}
      <p>Projects · {account.projects.join(", ") || "None linked"}</p>
      {current.map((bird) => <p key={bird.agentId}>Current · {bird.name} · {bird.instanceId} · {bird.model ? modelLabel(bird.model) : "Model unavailable"}</p>)}
      {routeLines(account, birds).map((line) => <p key={line}>{line}</p>)}
    </section>
  );
}

function Bird({ bird, data, disabled, save }: {
  bird: BirdSettings;
  data: Subscriptions;
  disabled: boolean;
  save: (change: BirdChange) => void;
}) {
  return (
    <section className="subscription-row" aria-label={bird.name}>
      <h3>{bird.name}{bird.name !== bird.project && ` · ${bird.project}`}</h3>
      <p>Current · {instanceName(data.accounts, bird.instanceId)} · {bird.model ? modelLabel(bird.model) : "Model unavailable"}</p>
      {bird.nextInstanceId !== bird.instanceId && bird.nextInstanceId && <p>Next account · {instanceName(data.accounts, bird.nextInstanceId)}</p>}
      <label>
        Next model
        <select value={bird.nextModel ?? ""} disabled={disabled || !bird.modelChoices.length} onChange={(e) => save({ model: e.target.value })}>
          {!bird.modelChoices.includes(bird.nextModel ?? "") && <option value={bird.nextModel ?? ""} disabled>{bird.nextModel ? modelLabel(bird.nextModel) : "Read only"}</option>}
          {bird.modelChoices.map((choice) => <option key={choice} value={choice}>{modelLabel(choice)}</option>)}
        </select>
      </label>
      {!bird.modelChoices.length && <p>Model changes unavailable for this bird.</p>}
      <label>
        Voice
        <select value={bird.voiceId ?? ""} disabled={disabled || !data.voices.length} onChange={(e) => save({ voiceId: e.target.value })}>
          {!data.voices.some((v) => v.id === bird.voiceId) && <option value={bird.voiceId ?? ""} disabled>Unavailable</option>}
          {data.voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name}</option>)}
        </select>
      </label>
      <label className="bird-permission">
        <input type="checkbox" checked={bird.allowSelfChanges} disabled={disabled} onChange={(e) => save({ allowSelfChanges: e.target.checked })} />
        Allow this bird to change its own model and voice
      </label>
    </section>
  );
}

export function SubscriptionDialog({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const now = useNow(60_000);
  const [birds, showBirds] = useState(false);
  const [data, setData] = useState<Subscriptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const loading = useRef(false);
  const invalidated = useRef(false);
  const connected = useSyncExternalStore(client.subscribe, () => client.getState().conn === "open");

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const run = useCallback(async (request: SubscriptionRequest) => {
    if (loading.current) {
      if (request.t === "subscriptions.get") invalidated.current = true;
      return;
    }
    loading.current = true;
    setError(null);
    setBusy(request.t === "subscriptions.get" ? "Checking…" : "Saving…");
    try {
      do {
        invalidated.current = false;
        const result = await client.subscriptions(request);
        setData(result);
        request = { t: "subscriptions.get" };
      } while (invalidated.current && dialog.current?.open);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load settings.");
    } finally {
      loading.current = false;
      setBusy("");
    }
  }, []);

  useEffect(() => {
    if (!connected) {
      setData(null);
      return;
    }
    const load = () => void run({ t: "subscriptions.get" });
    const timer = setTimeout(load, 0);
    const off = client.on("subscriptionsChanged", load);
    return () => { clearTimeout(timer); off(); };
  }, [run, connected]);

  return createPortal(
    <dialog ref={dialog} className="memory-dialog subscription-dialog" onCancel={close} aria-label="Subscriptions & birds">
      <header className="memory-head">
        <h2 className="memory-title">Subscriptions &amp; birds</h2>
        <button type="button" className="icon-btn" disabled={!!busy || !connected} onClick={() => run({ t: "subscriptions.get", refresh: true })} aria-label="Refresh subscriptions" title="Refresh">
          <RefreshIcon size={18} />
        </button>
        <button type="button" className="icon-btn" onClick={close} aria-label="Close subscriptions"><CloseIcon size={18} /></button>
      </header>
      <div className="memory-agents">
        <button type="button" className={cls("memory-agent", !birds && "is-on")} aria-pressed={!birds} onClick={() => showBirds(false)}>Accounts</button>
        <button type="button" className={cls("memory-agent", birds && "is-on")} aria-pressed={birds} onClick={() => showBirds(true)}>Birds</button>
      </div>
      {(!connected || error) && <p role="alert" className="na-error">{!connected ? "Offline. Reconnect to check settings." : error} {data && "Displayed settings may be stale. Refresh before editing."}</p>}
      {busy && <span role="status">{busy}</span>}
      {data && (
        <div key={String(birds)} className="memory-scroll" aria-busy={!!busy}>
          {birds ? (
            <>
              <p>Model changes apply to the next turn. Voice changes apply to new speech.</p>
              {!data.birds.length && <p>No birds configured.</p>}
              {data.birds.map((bird) => (
                <Bird key={bird.agentId} bird={bird} data={data} disabled={!connected || !!busy || !!error}
                  save={(change) => run({ t: "subscriptions.set", agentId: bird.agentId, revision: bird.revision, ...change })} />
              ))}
            </>
          ) : (
            <>
              <p>Limits are shared across each account. No separate project limits are reported. Projects include sub-agents, fallbacks and T3 routes.</p>
              {data.projectsError && <strong className="subscription-warning">{data.projectsError}</strong>}
              {!data.accounts.length && <p>No accounts available.</p>}
              {data.accounts.map((account) => <Account key={account.id} account={account} birds={data.birds} now={now} />)}
            </>
          )}
        </div>
      )}
    </dialog>,
    document.body
  );
}
