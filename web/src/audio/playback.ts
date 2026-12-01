const playing = new Set<object>();
const sounding = new Set<object>();
let loudEndedAt = Number.NEGATIVE_INFINITY;
let soundEndedAt = Number.NEGATIVE_INFINITY;

export type EchoGuard = { loud: boolean; any: boolean };

export function setPlaying(owner: object, active: boolean, now = performance.now()): void {
  const before = playing.size > 0;
  if (active) playing.add(owner);
  else playing.delete(owner);
  if (before && playing.size === 0) loudEndedAt = now;
}

export function setSounding(owner: object, active: boolean, now = performance.now()): void {
  const before = sounding.size > 0;
  if (active) sounding.add(owner);
  else sounding.delete(owner);
  if (before && sounding.size === 0) soundEndedAt = now;
}

export function playbackActive(): boolean {
  return playing.size > 0;
}

export function echoGuard(holdMs: number, now = performance.now()): EchoGuard {
  const loud = playing.size > 0 || now - loudEndedAt < holdMs;
  return { loud, any: loud || sounding.size > 0 || now - soundEndedAt < holdMs };
}
