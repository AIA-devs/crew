import type { DeviceEnv, DeviceInput, Message } from "../store.ts";
import { TEXT } from "../texts.ts";
import type { CallView } from "../voice/call.ts";

export const PREVIEW_MAX = 180;
export const OPTIONS_MAX = 6;
export const OPTION_MAX = 64;
export const RECOMMENDATION_MAX = 120;
export const QUESTION_CATEGORY = "QUESTION";
export const MESSAGE_CATEGORY = "MESSAGE";
export const ALERT_SOUND = "chirp.wav";

export const PRESENCE_FRESH_MS = 30_000;
export const JUST_LEFT_MS = 120_000;

export type Presence = { visible: boolean; agentId: string | null; why?: string };

export type ClientKind = "web" | "ios";

export type ClientState = { kind: ClientKind; heardAt: number; presence: Presence | null };

export type Looker = { kind: ClientKind; agentId: string | null; ageMs: number };

export type Bystander = Looker & { why: string };

export type JustLeftMode = "push" | "quiet" | "hold";

export type JustLeft = { mode: JustLeftMode; agoMs: number | null };

export type AlertPayload = {
  aps: { alert: { title: string; subtitle?: string; body: string }; sound?: string; "interruption-level"?: "passive"; "thread-id": string; category?: string; badge?: number };
  agentId: string;
  messageId: number | null;
  questionId?: string;
  options?: string[];
  recommendation?: string;
  callId?: string;
};

export type VoipPayload = { callId: string; agentId: string; agentName: string; reason: string };

export type PushPlan =
  | { type: "alert"; purpose: "message" | "question" | "secret" | "missed-call"; agentId: string; collapseId: string | null; suppressible: boolean; payload: AlertPayload }
  | { type: "voip"; purpose: "ring"; agentId: string; payload: VoipPayload };

export type PlanContext = {
  agentName(agentId: string): string;
  isNewMessage(messageId: number): boolean;
  previousCallStatus(callId: string): CallView["status"] | null;
  callMessageId(callId: string): number | null;
};

export type BadgeInput = { unread: number; attention: number; overlap: number };

export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}[-+*]\s+/gm, "")
    .replace(/^\s{0,3}\d+[.)]\s+/gm, "")
    .replace(/~~|[*_#>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function preview(text: string, max = PREVIEW_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

export function notifiable(message: Message): boolean {
  if (message.role !== "agent") return false;
  if (message.kind === "question") return message.body?.status !== "answered";
  if (message.kind === "secret") return message.body?.status === "pending";
  if (message.kind !== "text") return false;
  const via = message.body?.via;
  if (via === "call" || via === "event") return false;
  return typeof message.body?.text === "string" && message.body.text.trim() !== "";
}

export function messageAlert(message: Message, agentName: string): PushPlan | null {
  if (!notifiable(message)) return null;
  const base = { sound: ALERT_SOUND, "thread-id": message.agentId };
  if (message.kind === "question") {
    const questionId = String(message.body?.questionId ?? "");
    const question = preview(String(message.body?.question ?? "")) || preview(String(message.body?.task ?? ""));
    const task = preview(String(message.body?.task ?? ""), 60);
    const tag = message.body?.urgent === true ? "Urgent" : "Question";
    const subtitle = task ? `${tag} · ${task}` : tag;
    const raw: unknown[] = Array.isArray(message.body?.options) ? message.body.options : [];
    const options = raw
      .map((option) => preview(plainText(String(option)), OPTION_MAX))
      .filter(Boolean)
      .slice(0, OPTIONS_MAX);
    const recommendation = preview(plainText(String(message.body?.recommendation ?? "")), RECOMMENDATION_MAX);
    return {
      type: "alert",
      purpose: "question",
      agentId: message.agentId,
      collapseId: null,
      suppressible: true,
      payload: { aps: { alert: { title: agentName, subtitle, body: question }, ...base, category: QUESTION_CATEGORY }, agentId: message.agentId, messageId: message.id, questionId, options, recommendation },
    };
  }
  if (message.kind === "secret") {
    const label = preview(String(message.body?.label ?? ""), 120) || "a secret";
    const from = message.body?.from;
    const body = from?.kind === "sub-agent" || from?.kind === "linked" ? `“${preview(String(from.title ?? ""), 60)}” needs a secret: ${label}` : `Needs a secret: ${label}`;
    return {
      type: "alert",
      purpose: "secret",
      agentId: message.agentId,
      collapseId: null,
      suppressible: true,
      payload: { aps: { alert: { title: agentName, body: preview(body) }, ...base }, agentId: message.agentId, messageId: message.id },
    };
  }
  const body = preview(plainText(String(message.body.text))) || "New message";
  return {
    type: "alert",
    purpose: "message",
    agentId: message.agentId,
    collapseId: null,
    suppressible: true,
    payload: { aps: { alert: { title: agentName, body }, ...base, category: MESSAGE_CATEGORY }, agentId: message.agentId, messageId: message.id },
  };
}

export function missedCallAlert(call: CallView, messageId: number | null, agentName: string): PushPlan {
  return {
    type: "alert",
    purpose: "missed-call",
    agentId: call.agentId,
    collapseId: `call-${call.id}`.slice(0, 64),
    suppressible: false,
    payload: {
      aps: { alert: { title: agentName, body: preview(TEXT.missedCall((call.reason ?? "").trim())) }, sound: ALERT_SOUND, "thread-id": call.agentId },
      agentId: call.agentId,
      messageId,
      callId: call.id,
    },
  };
}

export function ringPush(call: CallView, agentName: string): PushPlan {
  return { type: "voip", purpose: "ring", agentId: call.agentId, payload: { callId: call.id, agentId: call.agentId, agentName, reason: call.reason ?? "" } };
}

export function planFrame(frame: unknown, ctx: PlanContext): PushPlan[] {
  if (!frame || typeof frame !== "object") return [];
  const f = frame as { t?: unknown; message?: Message; call?: CallView };
  if (f.t === "message" && f.message && typeof f.message.id === "number") {
    if (!ctx.isNewMessage(f.message.id)) return [];
    const plan = messageAlert(f.message, ctx.agentName(f.message.agentId));
    return plan ? [plan] : [];
  }
  if (f.t === "call" && f.call && typeof f.call.id === "string") {
    const call = f.call;
    const before = ctx.previousCallStatus(call.id);
    if (call.direction !== "out" || before === call.status) return [];
    if (call.status === "ringing") return [ringPush(call, ctx.agentName(call.agentId))];
    if (call.status === "missed") return [missedCallAlert(call, ctx.callMessageId(call.id), ctx.agentName(call.agentId))];
  }
  return [];
}

export function fresh(client: ClientState, now: number): boolean {
  return now - client.heardAt <= PRESENCE_FRESH_MS;
}

function looking(client: ClientState, now: number): boolean {
  return client.presence?.visible === true && fresh(client, now);
}

export function notLooking(client: ClientState, agentId: string, now: number): string | null {
  const presence = client.presence;
  if (!presence) return "no presence";
  if (!presence.visible) return presence.why ?? "not visible";
  if (!fresh(client, now)) return "stale";
  if (client.kind === "ios" && presence.agentId !== agentId) return presence.agentId ? "other chat" : "list";
  return null;
}

function ageOf(client: ClientState, now: number): number {
  return Math.max(0, now - client.heardAt);
}

export function suppressors(plan: PushPlan, clients: Iterable<ClientState>, now: number): Looker[] {
  if (plan.type !== "alert" || !plan.suppressible) return [];
  const found: Looker[] = [];
  for (const client of clients) {
    if (notLooking(client, plan.agentId, now) !== null) continue;
    found.push({ kind: client.kind, agentId: client.presence!.agentId, ageMs: ageOf(client, now) });
  }
  return found;
}

export function bystanders(plan: PushPlan, clients: Iterable<ClientState>, now: number): Bystander[] {
  if (plan.type !== "alert" || !plan.suppressible) return [];
  const found: Bystander[] = [];
  for (const client of clients) {
    const why = notLooking(client, plan.agentId, now);
    if (why !== null) found.push({ kind: client.kind, agentId: client.presence?.agentId ?? null, ageMs: ageOf(client, now), why });
  }
  return found;
}

export function justLeft(plan: PushPlan, clients: Iterable<ClientState>, leftAt: number | null, now: number, mode: JustLeftMode, windowMs: number): JustLeft {
  if (plan.type !== "alert" || !plan.suppressible) return { mode: "push", agoMs: null };
  let last = leftAt;
  for (const client of clients) {
    if (looking(client, now)) return { mode: "push", agoMs: null };
    if (client.presence?.visible) last = Math.max(last ?? 0, client.heardAt);
  }
  if (last === null) return { mode: "push", agoMs: null };
  const agoMs = Math.max(0, now - last);
  return { mode: agoMs <= windowMs ? mode : "push", agoMs };
}

export function parseJustLeft(value: string | undefined): JustLeftMode {
  const mode = (value ?? "").trim().toLowerCase();
  return mode === "push" || mode === "hold" ? mode : "quiet";
}

export function hushed(plan: PushPlan): PushPlan {
  if (plan.type !== "alert" || (plan.purpose !== "message" && plan.purpose !== "question" && plan.purpose !== "secret")) return plan;
  const { sound: _sound, ...aps } = plan.payload.aps;
  return { ...plan, payload: { ...plan.payload, aps: { ...aps, "interruption-level": "passive" } } };
}

export function agentBadge(input: BadgeInput): number {
  return Math.max(0, input.attention + input.unread - input.overlap, input.attention);
}

export function badgeTotal(inputs: BadgeInput[]): number {
  return inputs.reduce((sum, input) => sum + agentBadge(input), 0);
}

export function withBadge(payload: AlertPayload, badge: number): AlertPayload {
  return { ...payload, aps: { ...payload.aps, badge } };
}

export function badgePayload(badge: number): { aps: { badge: number } } {
  return { aps: { badge } };
}

const HEX = /^[0-9a-fA-F]{16,400}$/;

function shortString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

export function parseDeviceFrame(frame: Record<string, unknown>): DeviceInput | null {
  const deviceId = shortString(frame.deviceId, 200);
  const bundleId = shortString(frame.bundleId, 200);
  if (!deviceId || !bundleId || frame.platform !== "ios") return null;
  if (frame.env !== "sandbox" && frame.env !== "production") return null;
  const env: DeviceEnv = frame.env;
  const input: DeviceInput = { deviceId, platform: "ios", env, bundleId };
  for (const key of ["apnsToken", "voipToken", "liveActivityToken"] as const) {
    const value = frame[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !HEX.test(value)) return null;
    input[key] = value.toLowerCase();
  }
  if (frame.liveActivities !== undefined && frame.liveActivities !== null) {
    if (typeof frame.liveActivities !== "boolean") return null;
    input.liveActivities = frame.liveActivities;
  }
  if (frame.appVersion !== undefined && frame.appVersion !== null) {
    const appVersion = shortString(frame.appVersion, 64);
    if (!appVersion) return null;
    input.appVersion = appVersion;
  }
  return input;
}

export function parsePresence(frame: Record<string, unknown>): Presence | null {
  if (typeof frame.visible !== "boolean") return null;
  if (frame.agentId !== null && frame.agentId !== undefined && typeof frame.agentId !== "string") return null;
  const agentId = typeof frame.agentId === "string" && frame.agentId.length <= 200 ? frame.agentId : null;
  const why = !frame.visible && typeof frame.why === "string" && /^[a-z][a-z -]{0,23}$/.test(frame.why) ? frame.why : null;
  return why ? { visible: frame.visible, agentId, why } : { visible: frame.visible, agentId };
}
