import { useSyncExternalStore } from "react";
import { calls } from "./callSession.ts";
import { client, newClientId } from "./client.ts";
import { realTimers, watchPress, type PressWatch } from "./pressWatch.ts";
import { dropToast, toast } from "./toast.ts";
import type { SwitchTo } from "./types.ts";

export type Press = { key: string; name: string; callId: string; clientId: string; floorVersion?: number };

export const SWITCH_OFFLINE = "No connection to the server";
const REFUSAL_MS = 6000;

let pressed: Press | null = null;
let watch: PressWatch | null = null;
let lost: { callId: string; floorVersion?: number; toast: number } | null = null;
const listeners = new Set<() => void>();

function settle(next: Press | null): void {
  watch?.stop();
  watch = null;
  pressed = next;
  for (const fn of listeners) fn();
}

function refuse(text: string): void {
  settle(null);
  toast(text, REFUSAL_MS);
}

function giveUp(press: Press): void {
  settle(null);
  lost = { callId: press.callId, floorVersion: press.floorVersion, toast: toast(`The call did not reach ${press.name}`, REFUSAL_MS) };
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function pressTile(tile: { key: string; name: string; to: SwitchTo }, callId: string): boolean {
  if (pressed) return false;
  const clientId = newClientId();
  if (!client.callFrame({ t: "call.switch", callId, to: tile.to, clientId })) {
    toast(SWITCH_OFFLINE);
    return false;
  }
  const press: Press = { key: tile.key, name: tile.name, callId, clientId, floorVersion: client.getState().calls[callId]?.floor?.floorVersion };
  settle(press);
  watch = watchPress(realTimers, () => giveUp(press));
  return true;
}

client.subscribe(() => {
  const move = pressed ?? lost;
  if (move?.floorVersion === undefined) return;
  const floor = client.getState().calls[move.callId]?.floor;
  if (!floor || floor.floorVersion <= move.floorVersion) return;
  if (lost) dropToast(lost.toast);
  lost = null;
  if (pressed) settle(null);
});

client.on("ack", (clientId, _callId, error) => {
  if (pressed?.clientId !== clientId) return;
  if (error) refuse(error);
  else watch?.acked();
});

calls.subscribe(() => {
  const s = calls.getState();
  if (lost && (!s || s.callId !== lost.callId || !!s.leaving)) {
    if (s) dropToast(lost.toast);
    lost = null;
  }
  if (pressed && (!s || s.callId !== pressed.callId || !!s.leaving)) settle(null);
});

export function usePress(): Press | null {
  return useSyncExternalStore(subscribe, () => pressed);
}
