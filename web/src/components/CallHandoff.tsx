import { useId, type RefObject } from "react";
import { onTheLine } from "../transfer.ts";
import { PhoneFillIcon } from "./icons.tsx";

export function TapToContinue({ name, server, button, onContinue, onSkip }: { name: string; server: string | null; button: RefObject<HTMLButtonElement | null>; onContinue: () => void; onSkip: () => void }) {
  const note = useId();
  return (
    <div className="st-tap" onClick={onContinue}>
      <button type="button" ref={button} className="st-tap-go" aria-label="Tap to continue the call" aria-describedby={note}>
        <span className="st-tap-ring" aria-hidden="true">
          <span className="cb green">
            <PhoneFillIcon size={32} />
          </span>
        </span>
        <span className="st-tap-label" aria-hidden="true">
          Tap to continue the call
        </span>
      </button>
      <p className="st-tap-note" id={note}>
        {onTheLine(name, server)}. Your browser plays sound only after a tap.
      </p>
      <button
        type="button"
        className="st-tap-skip"
        onClick={(e) => {
          e.stopPropagation();
          onSkip();
        }}
      >
        Not now
      </button>
    </div>
  );
}
