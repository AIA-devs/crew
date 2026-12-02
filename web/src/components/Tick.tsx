import { TICK_LABEL, type Tick as TickState } from "../ticks.ts";
import { cls } from "../util.ts";
import { ClockIcon } from "./icons.tsx";

const SINGLE = "M3.2 6.4L6.3 9.5L12.9 2.3";
const DOUBLE = "M1.2 6.4L4.3 9.5L10.9 2.3M7.3 8.9L7.9 9.5L14.5 2.3";

export function Tick({ state, className }: { state: TickState; className?: string }) {
  return (
    <span className={cls("tick", `tick-${state}`, className)} data-tick={state} role="img" aria-label={TICK_LABEL[state]} title={TICK_LABEL[state]}>
      {state === "pending" ? (
        <ClockIcon size={11} strokeWidth={2.4} />
      ) : (
        <svg width="18" height="12" viewBox="0 0 18 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d={state === "sent" ? SINGLE : DOUBLE} />
        </svg>
      )}
    </span>
  );
}
