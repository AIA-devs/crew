import { clock, relativeShort, resetsShort } from "./time.ts";
import type { UsageLimit, UsageMeter, UsageSeverity } from "./types.ts";

const MINUS = "−";

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function severityOf(value: unknown): UsageSeverity {
  return value === "warning" || value === "critical" ? value : "normal";
}

function limitOf(value: unknown): UsageLimit | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const label = text(raw.label);
  const usedPercent = finite(raw.usedPercent);
  if (label === null || usedPercent === null) return null;
  return { label, usedPercent, resetsAt: text(raw.resetsAt), severity: severityOf(raw.severity) };
}

function meterOf(value: unknown): UsageMeter | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = raw.id;
  const leftPercent = finite(raw.leftPercent);
  if ((id !== "claude" && id !== "elevenlabs") || leftPercent === null) return null;
  return {
    id,
    name: text(raw.name) ?? (id === "claude" ? "Claude" : "ElevenLabs"),
    leftPercent,
    severity: severityOf(raw.severity),
    resetsAt: text(raw.resetsAt),
    spent24h: finite(raw.spent24h),
    spentSince: text(raw.spentSince),
    pace: raw.pace === true,
    limits: Array.isArray(raw.limits) ? raw.limits.map(limitOf).filter((l): l is UsageLimit => l !== null) : [],
    detail: text(raw.detail),
    checkedAt: text(raw.checkedAt) ?? "",
    error: text(raw.error)
  };
}

export function usageOf(value: unknown): UsageMeter[] {
  if (!Array.isArray(value)) return [];
  return value.map(meterOf).filter((m): m is UsageMeter => m !== null);
}

export function percentLabel(value: number): string {
  return `${Math.round(value)}%`;
}

export function spentDelta(meter: UsageMeter): string | null {
  if (meter.spent24h === null) return null;
  const spent = Math.round(meter.spent24h);
  return spent >= 1 ? `${MINUS}${spent}` : null;
}

function sinceClock(meter: UsageMeter): string {
  return meter.spentSince ? clock(meter.spentSince) : "";
}

export function meterLabel(meter: UsageMeter): string {
  const left = `${meter.name}: ${percentLabel(meter.leftPercent)} left`;
  if (meter.spent24h === null) return left;
  const since = sinceClock(meter);
  return `${left}, ${percentLabel(meter.spent24h)} used ${since ? `since ${since}` : "in the last 24 hours"}`;
}

export function spentLine(meter: UsageMeter): string {
  if (meter.spent24h === null) return "Last 24 h: not known yet";
  const since = sinceClock(meter);
  return `${since ? `Since ${since}` : "Last 24 h"}: ${percentLabel(meter.spent24h)} used`;
}

export function usedLabel(limit: UsageLimit): string {
  return `${percentLabel(limit.usedPercent)} used`;
}

export function resetLabel(iso: string | null, now: number): string {
  const when = resetsShort(iso, now);
  return when ? `resets ${when}` : "";
}

export function checkedLine(meter: UsageMeter, now: number): string {
  const short = relativeShort(meter.checkedAt, now);
  if (!short) return "";
  const when = short === "now" ? "just now" : /\d (min|h)$/.test(short) ? `${short} ago` : `on ${short}`;
  return `${meter.error ? "Last checked" : "Checked"} ${when}`;
}

export type UsagePlacement = "above" | "right" | "below";

export type UsagePlace = { placement: UsagePlacement; style: { left: number; top?: number; bottom?: number; maxHeight: number } };

const GAP = 8;

export function placeUsage(button: HTMLElement): UsagePlace {
  const r = button.getBoundingClientRect();
  const height = window.innerHeight;
  const rail = button.closest(".sidebar-rail");
  if (rail) {
    const bottom = Math.max(GAP, height - r.bottom);
    return { placement: "right", style: { left: rail.getBoundingClientRect().right + GAP, bottom, maxHeight: height - bottom - GAP } };
  }
  const left = Math.max(GAP, r.left);
  if (button.closest(".phone-top")) {
    const top = r.bottom + 6;
    return { placement: "below", style: { left, top, maxHeight: height - top - GAP } };
  }
  return { placement: "above", style: { left, bottom: height - r.top + GAP, maxHeight: r.top - 2 * GAP } };
}
