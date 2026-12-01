import { useEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { calls } from "../callSession.ts";
import { client } from "../client.ts";
import { toast } from "../toast.ts";
import type { AgentView, VoiceView } from "../types.ts";
import { cls } from "../util.ts";
import { previews, usePreview, type PreviewLang } from "../voicePreview.ts";
import { CheckIcon, ChevronRightIcon, CloseIcon } from "./icons.tsx";

const GENDER: Record<VoiceView["gender"], string> = { female: "Female", male: "Male", neutral: "Neutral" };
const CONFIRM_MS = 6000;

let langChoice: PreviewLang = "ru";

function PlayButton({ voice, lang, small, rate, label }: { voice: VoiceView; lang: PreviewLang; small?: boolean; rate?: number; label?: string }) {
  const preview = usePreview();
  const session = useSyncExternalStore(calls.subscribe, calls.getState);
  const mine = preview?.voiceId === voice.id && preview.lang === lang ? preview.phase : null;
  return (
    <button
      type="button"
      className={cls("play-btn", small && "small", mine && `is-${mine}`)}
      onClick={(e) => {
        e.stopPropagation();
        previews.toggle(voice.id, voice.preview, lang, rate);
      }}
      disabled={!!session}
      aria-pressed={!!mine}
      aria-label={mine ? `Stop the ${voice.name} sample` : (label ?? `Play the ${voice.name} sample${lang === "en" ? " in English" : ""}`)}
      title={session ? "Not available during a call" : mine ? "Stop" : "Play a sample"}
    >
      <svg className="play-ic" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8 5.6v12.8c0 .7.8 1.2 1.4.8l10-6.4a.9.9 0 0 0 0-1.6l-10-6.4C8.8 4.4 8 4.9 8 5.6z" />
      </svg>
      <span className="play-bars" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </button>
  );
}

export function RateSample({ voice, rate, label }: { voice: VoiceView; rate: number; label: string }) {
  return <PlayButton voice={voice} lang={langChoice} rate={rate} small label={label} />;
}

function useVoiceChoice(agent: AgentView) {
  const [pending, setPending] = useState<string | null>(null);
  const current = agent.voiceId ?? null;
  useEffect(() => {
    if (pending && pending === current) setPending(null);
  }, [current, pending]);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => {
      setPending(null);
      toast("The voice didn’t change. Try again.");
    }, CONFIRM_MS);
    return () => clearTimeout(t);
  }, [pending]);
  useEffect(() => setPending(null), [agent.id]);
  const choose = (voiceId: string) => {
    if (voiceId === (pending ?? current)) return;
    if (voiceId === current) {
      setPending(null);
      return;
    }
    if (!client.setVoice(agent.id, voiceId)) {
      toast("No connection to the server");
      return;
    }
    setPending(voiceId);
  };
  return { selected: pending ?? current, pending, choose };
}

export function VoiceCard({ agent, voices, onOpen, phone, opener }: { agent: AgentView; voices: VoiceView[]; onOpen: () => void; phone: boolean; opener?: Ref<HTMLButtonElement> }) {
  const voice = voices.find((v) => v.id === agent.voiceId) ?? null;
  if (phone) {
    return (
      <div className="voice-card is-phone">
        {voice && <PlayButton voice={voice} lang={langChoice} />}
        <button type="button" ref={opener} className="voice-card-main" onClick={onOpen} aria-label={`Voice: ${voice?.name ?? "not set"}. Change voice`}>
          <span className="voice-card-text">
            <span className="voice-name">
              {voice?.name ?? "No voice yet"}
              {voice && <span className="voice-gender">{GENDER[voice.gender]}</span>}
            </span>
            {voice && <span className="voice-desc">{voice.description}</span>}
          </span>
          <ChevronRightIcon size={16} strokeWidth={2} className="voice-go" />
        </button>
      </div>
    );
  }
  return (
    <div className="voice-card panel-card">
      <div className="voice-card-head">
        <span className="panel-card-label">Voice</span>
        <button type="button" ref={opener} className="voice-change" onClick={onOpen} disabled={voices.length === 0}>
          Change
        </button>
      </div>
      <div className="voice-card-row">
        {voice && <PlayButton voice={voice} lang={langChoice} small />}
        <span className="voice-card-text">
          <span className="voice-name panel-card-main">
            {voice?.name ?? (voices.length ? "No voice yet" : "Loading voices…")}
            {voice && <span className="voice-gender">{GENDER[voice.gender]}</span>}
          </span>
          {voice && <span className="voice-desc">{voice.description}</span>}
        </span>
      </div>
    </div>
  );
}

export function VoiceSheet({ agent, voices, open, phone, onClose }: { agent: AgentView; voices: VoiceView[]; open: boolean; phone: boolean; onClose: () => void }) {
  const { selected, pending, choose } = useVoiceChoice(agent);
  const [lang, setLang] = useState<PreviewLang>(langChoice);
  const list = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    langChoice = lang;
  }, [lang]);

  useEffect(() => {
    if (!open) {
      previews.stop();
      return;
    }
    const el = list.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    el?.scrollIntoView({ block: "center" });
    const t = setTimeout(() => (el ?? close.current)?.focus({ preventScroll: true }), 60);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  useEffect(() => () => previews.stop(), []);

  const move = (from: HTMLElement, step: number) => {
    const items = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
    const i = items.indexOf(from);
    const next = items[(i + step + items.length) % items.length];
    next?.focus();
  };

  return (
    <>
      {phone && <div className={cls("sheet-backdrop", open && "is-open")} onClick={onClose} aria-hidden="true" />}
      <div className={cls("voice-sheet", phone && "is-phone", open && "is-open")} role="dialog" aria-label={`Voice for ${agent.name}`} aria-hidden={!open} inert={!open}>
        {phone && <span className="sheet-grabber" aria-hidden="true" />}
        <header className="voice-sheet-head">
          <h2 className="voice-sheet-title">Voice for {agent.name}</h2>
          <button type="button" ref={close} className="icon-btn small" onClick={onClose} aria-label="Close voices">
            <CloseIcon size={16} strokeWidth={2.2} />
          </button>
        </header>
        <div className="voice-sheet-sub">
          <span>Sample in</span>
          <div className="segmented small" role="radiogroup" aria-label="Sample language">
            {(["ru", "en"] as const).map((l) => (
              <button
                key={l}
                type="button"
                role="radio"
                aria-checked={lang === l}
                className={cls(lang === l && "is-on")}
                onClick={() => {
                  previews.stop();
                  setLang(l);
                }}
              >
                {l === "ru" ? "Russian" : "English"}
              </button>
            ))}
          </div>
        </div>
        <div className="voice-list" ref={list} role="radiogroup" aria-label="Voices">
          {voices.map((v) => {
            const on = v.id === selected;
            return (
              <div key={v.id} className={cls("voice-row", on && "is-on", on && pending === v.id && "is-pending")}>
                <PlayButton voice={v} lang={lang} />
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className="voice-pick"
                  onClick={() => choose(v.id)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                      e.preventDefault();
                      move(e.currentTarget, 1);
                    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                      e.preventDefault();
                      move(e.currentTarget, -1);
                    }
                  }}
                  tabIndex={on || (!selected && v === voices[0]) ? 0 : -1}
                  data-voice={v.id}
                >
                  <span className="voice-row-text">
                    <span className="voice-name">
                      {v.name}
                      <span className="voice-gender">{GENDER[v.gender]}</span>
                    </span>
                    <span className="voice-desc">{v.description}</span>
                  </span>
                  <span className="voice-check" aria-hidden="true">
                    <CheckIcon size={14} strokeWidth={2.6} />
                  </span>
                </button>
              </div>
            );
          })}
          {voices.length === 0 && <p className="voice-empty">No voices are available yet.</p>}
        </div>
      </div>
    </>
  );
}
