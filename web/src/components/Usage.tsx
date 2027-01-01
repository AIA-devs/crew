import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { client } from "../client.ts";
import type { UsageMeter } from "../types.ts";
import { checkedLine, meterLabel, percentLabel, placeUsage, resetLabel, spentDelta, spentLine, usedLabel, type UsagePlace } from "../usage.ts";
import { useNow } from "../useNow.ts";
import { cls } from "../util.ts";
import { SubscriptionDialog } from "./Subscriptions.tsx";
import { ChevronRightIcon, GaugeIcon, SparkleFillIcon, WaveformIcon } from "./icons.tsx";

type Mode = "open" | "rail" | "phone";

function Glyph({ id, size }: { id: UsageMeter["id"]; size: number }) {
  if (id === "claude") return <SparkleFillIcon size={size} className="usage-glyph" />;
  return <WaveformIcon size={size} className="usage-glyph" />;
}

function Indicator({ meter, mode }: { meter: UsageMeter; mode: Mode }) {
  const label = meterLabel(meter);
  const delta = mode === "rail" ? null : spentDelta(meter);
  return (
    <span
      className={cls("usage-meter", meter.pace && "is-pace", meter.error && "is-stale")}
      role="img"
      aria-label={label}
      title={mode === "phone" ? undefined : label}
      data-meter={meter.id}
      data-severity={meter.severity}
    >
      <Glyph id={meter.id} size={12} />
      <span className="usage-left">{percentLabel(meter.leftPercent)}</span>
      {delta && <span className="usage-delta">{delta}</span>}
    </span>
  );
}

function Details({ meters, place, popRef, manage }: { manage: () => void; meters: UsageMeter[]; place: UsagePlace; popRef: RefObject<HTMLDivElement | null> }) {
  const now = useNow(10_000);
  return createPortal(
    <div ref={popRef} className={cls("settings-menu", "usage-pop", `from-${place.placement}`)} style={place.style} role="dialog" aria-label="Usage" tabIndex={-1}>
      {meters.map((m) => (
        <section key={m.id} className={cls("usage-card", m.error && "is-error")} data-meter={m.id} aria-label={m.name}>
          <div className="usage-head">
            <span className="usage-name">
              <Glyph id={m.id} size={14} />
              {m.name}
            </span>
            <span className="usage-left-line" data-severity={m.severity}>
              {percentLabel(m.leftPercent)} left
            </span>
          </div>
          {m.limits.length > 0 && (
            <ul className="usage-limits">
              {m.limits.map((l, i) => (
                <li key={`${i}:${l.label}`} className="usage-limit">
                  <span className="usage-limit-label">{l.label}</span>
                  <span className="usage-limit-used" data-severity={l.severity}>
                    {usedLabel(l)}
                  </span>
                  {l.resetsAt && <span className="usage-limit-reset">{resetLabel(l.resetsAt, now)}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="usage-line is-spent">{spentLine(m)}</p>
          {m.pace && <p className="usage-line is-pace">At this pace it runs out before the reset</p>}
          {m.detail && <p className="usage-line is-detail">{m.detail}</p>}
          {m.error && <p className="usage-line is-error">{m.error}</p>}
          <p className="usage-line is-checked">{checkedLine(m, now)}</p>
        </section>
      ))}
      <button type="button" className="subscription-link" onClick={manage}>Subscriptions &amp; birds <ChevronRightIcon size={16} /></button>
    </div>,
    document.body
  );
}

export function UsageButton({ meters, mode }: { meters: UsageMeter[]; mode: Mode }) {
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [place, setPlace] = useState<UsagePlace | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const shown = meters.length > 0;

  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  useEffect(() => setOpen(false), [mode]);

  useLayoutEffect(() => {
    if (!open || !button.current) {
      setPlace(null);
      return;
    }
    const update = () => button.current && setPlace(placeUsage(button.current));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open]);

  const placed = place !== null;
  useEffect(() => {
    if (open && placed) pop.current?.focus({ preventScroll: true });
  }, [open, placed]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (button.current?.contains(t) || pop.current?.contains(t)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        button.current?.focus();
      } else if (e.key === "Tab" && (e.shiftKey || document.activeElement !== pop.current)) {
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

  const manage = () => {
    setOpen(false);
    setManaging(true);
  };

  const toggle = () => {
    if (!open) client.refreshUsage();
    setOpen(!open);
  };

  return (
    <>
      <button ref={button} type="button" className={shown ? cls("usage", open && "is-open") : "icon-btn small"}
        onClick={shown ? toggle : manage} aria-haspopup="dialog" aria-expanded={open || managing}
        title={shown ? "Usage, subscriptions & birds" : "Subscriptions & birds"} aria-label={shown ? undefined : "Subscriptions & birds"}>
        {!shown && <GaugeIcon size={18} />}
        {meters.map((m) => (
          <Indicator key={m.id} meter={m} mode={mode} />
        ))}
      </button>
      {open && place && <Details meters={meters} place={place} popRef={pop} manage={manage} />}
      {managing && <SubscriptionDialog close={() => { setManaging(false); requestAnimationFrame(() => button.current?.focus({ preventScroll: true })); }} />}
    </>
  );
}
