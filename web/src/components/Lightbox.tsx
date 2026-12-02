import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CloseIcon, ExternalIcon } from "./icons.tsx";

type Shown = { src: string; name: string };

let shown: Shown | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function openImage(src: string, name: string): void {
  shown = { src, name };
  emit();
}

function close(): void {
  if (!shown) return;
  shown = null;
  emit();
}

export function Lightbox() {
  const item = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => shown
  );
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!item) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      before?.focus();
    };
  }, [item]);
  if (!item) return null;
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={item.name} onClick={close}>
      <img className="lightbox-img" src={item.src} alt={item.name} onClick={(e) => e.stopPropagation()} />
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span className="lightbox-name">{item.name}</span>
        <a className="icon-btn" href={item.src} target="_blank" rel="noopener noreferrer" aria-label="Open the original in a new tab" title="Open the original">
          <ExternalIcon size={18} />
        </a>
        <button ref={closeBtn} type="button" className="icon-btn" onClick={close} aria-label="Close" title="Close (Esc)">
          <CloseIcon size={20} />
        </button>
      </div>
    </div>,
    document.body
  );
}
