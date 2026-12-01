import { useSyncExternalStore } from "react";
import { calls } from "./callSession.ts";
import { toast } from "./toast.ts";

export type PreviewLang = "ru" | "en";
export type PreviewState = { voiceId: string; lang: PreviewLang; phase: "loading" | "playing" } | null;

export function previewUrl(url: string, lang: PreviewLang): string {
  if (lang !== "en") return url;
  return `${url}${url.includes("?") ? "&" : "?"}lang=en`;
}

class PreviewPlayer {
  private audio: HTMLAudioElement | null = null;
  private state: PreviewState = null;
  private listeners = new Set<() => void>();

  constructor() {
    calls.subscribe(() => {
      if (calls.getState()) this.stop();
    });
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getState = (): PreviewState => this.state;

  private set(s: PreviewState): void {
    this.state = s;
    for (const fn of this.listeners) fn();
  }

  toggle(voiceId: string, url: string, lang: PreviewLang): void {
    if (this.state?.voiceId === voiceId && this.state.lang === lang) {
      this.stop();
      return;
    }
    this.stop();
    if (calls.getState()) return;
    const audio = new Audio();
    audio.preload = "auto";
    this.audio = audio;
    this.set({ voiceId, lang, phase: "loading" });
    const fail = () => {
      if (this.audio !== audio) return;
      this.stop();
      toast("Couldn’t play the voice sample");
    };
    audio.onplaying = () => {
      if (this.audio === audio) this.set({ voiceId, lang, phase: "playing" });
    };
    audio.onended = () => {
      if (this.audio === audio) this.stop();
    };
    audio.onerror = fail;
    audio.src = previewUrl(url, lang);
    void audio.play().catch(fail);
  }

  stop(): void {
    const audio = this.audio;
    this.audio = null;
    if (audio) {
      audio.onplaying = null;
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      } catch {
        void 0;
      }
    }
    if (this.state) this.set(null);
  }
}

export const previews = new PreviewPlayer();

export function usePreview(): PreviewState {
  return useSyncExternalStore(previews.subscribe, previews.getState);
}
