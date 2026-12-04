import { useId, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { LOOK_COLORS, LOOK_CRESTS, LOOK_SHAPES, randomLook, sameLook, type Look } from "../brand/bird.ts";
import { cls } from "../util.ts";
import { LookFigure } from "./Avatar.tsx";
import { DiceIcon } from "./icons.tsx";

export function shuffledLook(current: Look | null): Look {
  for (let i = 0; i < 8; i++) {
    const next = randomLook();
    if (!sameLook(next, current)) return next;
  }
  return randomLook();
}

export function lookLabel(look: Look): string {
  const shape = LOOK_SHAPES.find((s) => s.id === look.shape)?.label ?? look.shape;
  const color = LOOK_COLORS.find((c) => c.id === look.color)?.label ?? look.color;
  const crest = LOOK_CRESTS.find((c) => c.id === look.crest)?.label ?? look.crest;
  return `${shape} · ${color} · ${crest}`;
}

function nextIndex(key: string, index: number, count: number, columns: number): number | null {
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "ArrowDown":
      return columns > 1 ? (index + columns < count ? index + columns : index % columns) : (index + 1) % count;
    case "ArrowUp":
      return columns > 1 ? (index - columns >= 0 ? index - columns : index + columns * Math.floor((count - 1 - index) / columns)) : (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

function RadioGroup<T extends string>({
  label,
  shown,
  ids,
  value,
  columns,
  disabled,
  className,
  onChange,
  render
}: {
  label: string;
  shown?: string;
  ids: readonly T[];
  value: T;
  columns: number;
  disabled: boolean;
  className: string;
  onChange: (id: T) => void;
  render: (id: T, on: boolean) => { content: ReactNode; label: string; className?: string; style?: CSSProperties };
}) {
  const group = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled || e.altKey || e.metaKey || e.ctrlKey) return;
    const index = ids.indexOf(value);
    const cols = columns > 1 && group.current ? Math.max(1, getComputedStyle(group.current).gridTemplateColumns.split(" ").filter(Boolean).length) : columns;
    const next = nextIndex(e.key, index < 0 ? 0 : index, ids.length, cols);
    if (next === null) return;
    e.preventDefault();
    onChange(ids[next]);
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div className="look-row">
      <span className="look-row-label">
        <span id={labelId}>{label}</span>
        {shown && <span className="look-row-value"> · {shown}</span>}
      </span>
      <div ref={group} className={className} role="radiogroup" aria-labelledby={labelId} aria-disabled={disabled || undefined} onKeyDown={onKey}>
        {ids.map((id) => {
          const on = id === value;
          const item = render(id, on);
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={item.label}
              title={item.label}
              tabIndex={on ? 0 : -1}
              className={cls(item.className, on && "is-on")}
              style={item.style}
              disabled={disabled}
              data-look={id}
              onClick={() => onChange(id)}
            >
              {item.content}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LookStage({ look, size, disabled, onShuffle, children }: { look: Look; size: number; disabled: boolean; onShuffle: () => void; children?: ReactNode }) {
  const color = LOOK_COLORS.find((c) => c.id === look.color) ?? LOOK_COLORS[0];
  return (
    <div className="look-stage" style={{ "--look-soft": color.soft, "--look-base": color.base } as CSSProperties}>
      <span className="look-stage-glow" aria-hidden="true" />
      <LookFigure look={look} figure="full" size={size} still={false} className="look-stage-bird" />
      <span className="sr-only" aria-live="polite">
        {lookLabel(look)}
      </span>
      {children}
      <button type="button" className="look-shuffle" onClick={onShuffle} disabled={disabled} aria-label="Shuffle: a random look" title="A random look">
        <DiceIcon size={16} />
        <span>Shuffle</span>
      </button>
    </div>
  );
}

const SHAPE_IDS = LOOK_SHAPES.map((s) => s.id);
const COLOR_IDS = LOOK_COLORS.map((c) => c.id);
const CREST_IDS = LOOK_CRESTS.map((c) => c.id);

export function LookPicker({ look, disabled = false, onChange }: { look: Look; disabled?: boolean; onChange: (look: Look) => void }) {
  return (
    <div className="look-picker">
      <RadioGroup
        label="Body"
        ids={SHAPE_IDS}
        value={look.shape}
        columns={1}
        disabled={disabled}
        className="segmented look-shapes"
        onChange={(shape) => onChange({ ...look, shape })}
        render={(id) => ({ content: LOOK_SHAPES.find((s) => s.id === id)?.label ?? id, label: LOOK_SHAPES.find((s) => s.id === id)?.label ?? id })}
      />
      <RadioGroup
        label="Colour"
        shown={LOOK_COLORS.find((c) => c.id === look.color)?.label}
        ids={COLOR_IDS}
        value={look.color}
        columns={1}
        disabled={disabled}
        className="look-swatches"
        onChange={(color) => onChange({ ...look, color })}
        render={(id) => {
          const c = LOOK_COLORS.find((x) => x.id === id) ?? LOOK_COLORS[0];
          return { content: <span className="look-swatch-dot" aria-hidden="true" />, label: c.label, className: "look-swatch", style: { "--swatch": c.base, "--swatch-deep": c.deep } as CSSProperties };
        }}
      />
      <RadioGroup
        label="Crest"
        shown={LOOK_CRESTS.find((c) => c.id === look.crest)?.label}
        ids={CREST_IDS}
        value={look.crest}
        columns={4}
        disabled={disabled}
        className="look-crests"
        onChange={(crest) => onChange({ ...look, crest })}
        render={(id) => {
          const label = LOOK_CRESTS.find((c) => c.id === id)?.label ?? id;
          return {
            content: <LookFigure look={{ ...look, crest: id }} size={44} />,
            label,
            className: "look-crest"
          };
        }}
      />
    </div>
  );
}
