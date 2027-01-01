import { useEffect, useState } from "react";

export type EnvironmentLink = { name: string; url: string; current: boolean; front: string | null; frontId?: string };

export const browsingOnly = typeof location !== "undefined" && new URLSearchParams(location.search).has("crewBrowse");

function frontOf(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const name = (raw as { name?: unknown }).name;
  return typeof name === "string" && name.trim() ? name : null;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function environmentsOf(body: unknown, origin: string): EnvironmentLink[] {
  const raw = body && typeof body === "object" ? (body as { environments?: unknown }).environments : null;
  if (!Array.isArray(raw)) return [];
  const links: EnvironmentLink[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { name, url, front } = item as { name?: unknown; url?: unknown; front?: unknown };
    if (typeof name !== "string" || typeof url !== "string" || !name) continue;
    const target = originOf(url);
    if (target === null) continue;
    const frontId = (front as { agentId?: unknown } | null)?.agentId;
    links.push({ name, url, current: target === origin, front: frontOf(front), ...(typeof frontId === "string" && frontId ? { frontId } : {}) });
  }
  return links.length < 2 ? [] : links;
}

let cached: Promise<EnvironmentLink[]> | null = null;

function load(): Promise<EnvironmentLink[]> {
  cached ??= fetch("/api/environments", { headers: { accept: "application/json" }, cache: "no-store" })
    .then((res) => {
      if (!res.ok) throw new Error(`/api/environments answered ${res.status}`);
      return res.json();
    })
    .then((body) => environmentsOf(body, window.location.origin))
    .catch((error: unknown) => {
      cached = null;
      console.warn("crew: could not load environments", error);
      return [];
    });
  return cached;
}

export function environmentLinks(): Promise<EnvironmentLink[]> {
  return load();
}

export function reloadEnvironments(): Promise<EnvironmentLink[]> {
  cached = null;
  return load();
}

export function currentServer(): Promise<string | null> {
  return load().then((links) => links.find((l) => l.current)?.name ?? null);
}

export function useEnvironments(): EnvironmentLink[] {
  const [links, setLinks] = useState<EnvironmentLink[]>([]);
  useEffect(() => {
    let alive = true;
    void load().then((found) => {
      if (alive) setLinks(found);
    });
    return () => {
      alive = false;
    };
  }, []);
  return links;
}
