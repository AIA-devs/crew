import { memo, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { agentArt, agentTint, instantiate, logoArt, lookArt, type Art, type ArtState, type Figure } from "../brand/art.ts";
import { lookFromKey, lookKey, type Look } from "../brand/bird.ts";
import { client } from "../client.ts";
import { useResolvedTheme } from "../prefs.ts";
import { cls } from "../util.ts";

export type AvatarState = ArtState;

export function initials(name: string): string {
  const clean = name.trim();
  if (!clean) return "?";
  const words = clean.split(/[\s\-_·.]+/).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
  const w = words[0];
  if (w.length <= 3 && w === w.toUpperCase()) return w;
  if (w === w.toUpperCase()) return w.slice(0, 2);
  const caps = w.match(/\p{Lu}/gu);
  if (caps && caps.length >= 2) return caps.slice(0, 2).join("");
  return (w[0].toUpperCase() + (w[1] ?? "").toLowerCase()).trim();
}

function ArtView({ art, state, live, className, style }: { art: Art; state: AvatarState; live: boolean; className: string; style: CSSProperties }) {
  const html = useMemo(() => (art.kind === "svg" ? instantiate(art) : ""), [art]);
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const svg = host.current?.firstElementChild;
    if (!(svg instanceof SVGElement)) return;
    svg.dataset.state = state;
    if (live) svg.setAttribute("data-live", "");
    else svg.removeAttribute("data-live");
  }, [state, live, html]);
  if (art.kind === "img") {
    return (
      <span className={cls(className, "is-img")} style={style} data-state={state} data-art={art.key} aria-hidden="true">
        <img src={art.url} alt="" draggable={false} />
      </span>
    );
  }
  return <span ref={host} className={className} style={style} data-state={state} data-art={art.key} aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />;
}

function useAgentLook(id: string, given: Look | null | undefined): Look | null {
  const stored = useSyncExternalStore(client.subscribe, () => {
    if (given !== undefined) return "";
    const look = client.getState().agents.find((a) => a.id === id)?.look;
    return look ? lookKey(look) : "";
  });
  if (given !== undefined) return given;
  return stored ? lookFromKey(stored) : null;
}

export function useAgentTint(id: string, given?: Look | null): string | null {
  const look = useAgentLook(id, given);
  return useMemo(() => agentTint(id, look), [id, look]);
}

export const LookFigure = memo(function LookFigure({
  look,
  size,
  figure = "avatar",
  state = "idle",
  still = figure === "avatar",
  className
}: {
  look: Look;
  size: number;
  figure?: Figure;
  state?: AvatarState;
  still?: boolean;
  className?: string;
}) {
  const art = lookArt(look, figure);
  return <ArtView art={art} state={state} live={false} className={cls("avatar", "avatar-art", "avatar-look", still ? "avatar-avatar" : "is-alive", className)} style={{ width: size, height: size }} />;
});

export const Avatar = memo(function Avatar({
  id,
  name,
  size = 40,
  state = "idle",
  live = false,
  figure = "avatar",
  look: given,
  className
}: {
  id: string;
  name: string;
  size?: number;
  state?: AvatarState;
  live?: boolean;
  figure?: Figure;
  look?: Look | null;
  className?: string;
}) {
  const look = useAgentLook(id, given);
  const art = look ? lookArt(look, figure) : agentArt(id, figure, state);
  if (art) return <ArtView art={art} state={state} live={live} className={cls("avatar", "avatar-art", `avatar-${figure}`, className)} style={{ width: size, height: size }} />;
  const text = initials(name);
  return (
    <span
      className={cls("avatar", "avatar-placeholder", className)}
      style={{ width: size, height: size, fontSize: Math.round(size * (text.length > 2 ? 0.31 : 0.36)) }}
      data-state={state}
      aria-hidden="true"
    >
      {text}
    </span>
  );
});

export const CrewLogo = memo(function CrewLogo({ kind, height, dark, className }: { kind: "lockup" | "mark"; height: number; dark?: boolean; className?: string }) {
  const theme = useResolvedTheme();
  const art = logoArt(kind, dark ?? theme === "dark");
  if (art) {
    const style = art.kind === "svg" ? { height, width: Math.round(height * art.ratio) } : { height };
    return (
      <span className={cls("crew-logo", `crew-logo-${kind}`, className)} role="img" aria-label="Crew">
        <ArtView art={art} state="idle" live={false} className="crew-logo-art" style={style} />
      </span>
    );
  }
  return (
    <span className={cls("crew-logo", "crew-logo-placeholder", className)} role="img" aria-label="Crew">
      <span className="crew-logo-slot" style={{ width: height, height, borderRadius: Math.round(height * 0.28) }} />
      {kind === "lockup" && <span className="crew-logo-word">Crew</span>}
    </span>
  );
});
