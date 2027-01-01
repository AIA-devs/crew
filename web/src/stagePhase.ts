import type { Phase } from "./types.ts";

export type StagePhase = "offline" | "joining" | "connecting" | "listening" | "thinking" | "speaking" | "muted" | "nomic";

export const PHASE_LABEL: Record<StagePhase, string> = {
  offline: "offline",
  joining: "joining…",
  connecting: "connecting…",
  listening: "listening",
  thinking: "thinking",
  speaking: "speaking",
  muted: "muted",
  nomic: "no microphone"
};

type PhaseOf = { joining?: boolean; leaving?: string; callId: string | null; ringing?: boolean; mic: "starting" | "on" | "error"; muted: boolean; speaking?: boolean };

export function stagePhase(session: PhaseOf, phase: Phase | undefined, offline: boolean): StagePhase {
  if (offline) return "offline";
  if (session.joining) {
    if (session.mic === "error") return "nomic";
    return session.muted ? "muted" : "joining";
  }
  if (!session.callId || session.ringing || session.leaving) return "connecting";
  if (session.mic === "error") return "nomic";
  const agent: Phase = session.speaking ? "speaking" : (phase ?? "listening");
  if (session.muted && agent === "listening") return "muted";
  return agent;
}
