import { useSyncExternalStore } from "react";
import * as audio from "./audio/index.ts";
import { calls } from "./callSession.ts";
import { client } from "./client.ts";
import { toast } from "./toast.ts";

export type PreviewLang = "ru" | "en";
export type PreviewState = { voiceId: string; lang: PreviewLang; phase: "loading" | "playing" } | null;

export function previewUrl(url: string, lang: PreviewLang): string {
  if (lang !== "en") return url;
  return `${url}${url.includes("?") ? "&" : "?"}lang=en`;
}

class PreviewPlayer {
  private clip: { stop(): void } | null = null;
  private token = 0;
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

  toggle(voiceId: string, url: string, lang: PreviewLang, rate?: number): void {
    if (this.state?.voiceId === voiceId && this.state.lang === lang) {
      this.stop();
      return;
    }
    this.stop();
    if (calls.getState()) return;
    try {
      audio.unlockAudio();
    } catch (err) {
      console.error(err);
    }
    const token = ++this.token;
    this.set({ voiceId, lang, phase: "loading" });
    void this.play(token, voiceId, url, lang, rate);
  }

  private async play(token: number, voiceId: string, url: string, lang: PreviewLang, rate?: number): Promise<void> {
    try {
      const res = await fetch(previewUrl(url, lang), { cache: "no-store" });
      if (!res.ok) throw new Error(`preview ${res.status}`);
      const data = await res.arrayBuffer();
      if (token !== this.token) return;
      const clip = await audio.playClip(data, rate ?? client.getState().speechRate, () => {
        if (token === this.token) this.stop();
      });
      if (token !== this.token) {
        clip.stop();
        return;
      }
      this.clip = clip;
      this.set({ voiceId, lang, phase: "playing" });
    } catch (err) {
      if (token !== this.token) return;
      console.error(err);
      this.stop();
      toast("Couldn’t play the voice sample");
    }
  }

  stop(): void {
    this.token += 1;
    const clip = this.clip;
    this.clip = null;
    clip?.stop();
    if (this.state) this.set(null);
  }
}

export const previews = new PreviewPlayer();

export function usePreview(): PreviewState {
  return useSyncExternalStore(previews.subscribe, previews.getState);
}
