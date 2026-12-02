import type { Config } from "../config.ts";
import { errorText } from "../errors.ts";
import type { DeviceEnv, DeviceRow, Store } from "../store.ts";
import type { AgentView } from "../supervisor.ts";
import type { CallView } from "../voice/call.ts";
import { ApnsClient, type ApnsRequest, type ApnsResult, deadToken } from "./apns.ts";
import { keyFileProblem } from "./keys.ts";
import { type BadgeInput, badgePayload, badgeTotal, type ClientState, hushed, planFrame, preview, type PushPlan, suppressors, withBadge } from "./policy.ts";

export type PushSender = { send(request: ApnsRequest): Promise<ApnsResult>; close(): void };

export type PushDeps = {
  cfg: Pick<Config, "apnsKeyFile" | "apnsKeyId" | "apnsTeamId" | "apnsHost" | "iosBundleId">;
  store: Store;
  views(): AgentView[];
  agentName(agentId: string): string;
  clients(): Iterable<ClientState>;
  asleep?(): boolean;
  log(kind: string, agentId: string | null, detail: unknown): void;
  now?(): Date;
  badgeDelayMs?: number;
  sender?: PushSender;
};

export type PushStatus = { enabled: boolean; missing: string[] };

export type Delivery = { status: number | null; reason: string | null; tokenCleared: boolean };

export type TestPushResult = { deviceId: string; env: DeviceEnv; token: string | null; skipped: string | null } & Delivery;

export const TEST_TEXT = "Test notification from Crew";

const SETTING_NAMES: Record<string, string> = { CREW_APNS_KEY_FILE: "key file", CREW_APNS_KEY_ID: "key id", CREW_APNS_TEAM_ID: "team id" };

const ALERT_TTL_S = 24 * 60 * 60;
const BADGE_TTL_S = 60 * 60;
const VOIP_TTL_S = 60;

export function pushStatus(cfg: PushDeps["cfg"]): PushStatus {
  const missing: string[] = [];
  if (!cfg.apnsKeyFile) missing.push("CREW_APNS_KEY_FILE");
  if (!cfg.apnsKeyId) missing.push("CREW_APNS_KEY_ID");
  if (!cfg.apnsTeamId) missing.push("CREW_APNS_TEAM_ID");
  return { enabled: missing.length === 0, missing };
}

export function pushOffText(status: PushStatus): string {
  return `push is off: missing ${status.missing.map((name) => `${SETTING_NAMES[name] ?? name} (${name})`).join(", ")}`;
}

export function tail(token: string): string {
  return `…${token.slice(-6)}`;
}

export class Push {
  readonly status: PushStatus;
  private readonly deps: PushDeps;
  private readonly sender: PushSender | null;
  private readonly badgeDelayMs: number;
  private readonly callStatus = new Map<string, CallView["status"]>();
  private lastMessageId: number;
  private badgeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Set<Promise<unknown>>();
  private stopped = false;

  constructor(deps: PushDeps) {
    this.deps = deps;
    this.status = pushStatus(deps.cfg);
    this.badgeDelayMs = deps.badgeDelayMs ?? 3000;
    const cfg = deps.cfg;
    this.sender = this.status.enabled
      ? (deps.sender ?? new ApnsClient({ keyFile: cfg.apnsKeyFile!, keyId: cfg.apnsKeyId!, teamId: cfg.apnsTeamId!, host: cfg.apnsHost }, { now: () => this.nowMs() }))
      : null;
    this.lastMessageId = deps.store.maxMessageId();
  }

  get enabled(): boolean {
    return this.sender !== null;
  }

  private nowMs(): number {
    return (this.deps.now?.() ?? new Date()).getTime();
  }

  observe(frame: unknown): void {
    if (this.stopped) return;
    try {
      this.handle(frame);
    } catch (error) {
      this.deps.log("push-error", null, { error: errorText(error) });
    }
  }

  private handle(frame: unknown): void {
    const f = frame as { t?: unknown; call?: CallView };
    if (f?.t === "agent") {
      this.scheduleBadge();
      return;
    }
    const plans = planFrame(frame, {
      agentName: (agentId) => this.deps.agentName(agentId),
      isNewMessage: (id) => {
        if (id <= this.lastMessageId) return false;
        this.lastMessageId = id;
        return true;
      },
      previousCallStatus: (callId) => this.callStatus.get(callId) ?? null,
      callMessageId: (callId) => this.deps.store.findCall(callId)?.id ?? null,
    });
    if (f?.t === "call" && f.call && typeof f.call.id === "string") this.rememberCall(f.call);
    if (!this.sender) return;
    for (const plan of plans) {
      const by = suppressors(plan, this.deps.clients(), this.nowMs());
      if (by.length > 0) {
        this.deps.log("push-suppressed", plan.agentId, { purpose: plan.purpose, messageId: plan.type === "alert" ? plan.payload.messageId : null, by });
        continue;
      }
      const quiet = this.asleep() ? hushed(plan) : plan;
      this.dispatch(quiet, quiet !== plan);
    }
  }

  private rememberCall(call: CallView): void {
    this.callStatus.set(call.id, call.status);
    if (this.callStatus.size > 200) {
      const oldest = this.callStatus.keys().next().value;
      if (oldest !== undefined) this.callStatus.delete(oldest);
    }
  }

  private devices(): DeviceRow[] {
    return this.deps.store.devices().filter((device) => this.skipReason(device) === null);
  }

  get bundleId(): string {
    return this.deps.cfg.iosBundleId;
  }

  skipReason(device: DeviceRow): string | null {
    if (device.platform !== "ios") return `platform ${device.platform} is not ios`;
    if (device.bundleId !== this.deps.cfg.iosBundleId) return `bundle id ${device.bundleId} is not ${this.deps.cfg.iosBundleId}`;
    return null;
  }

  keyProblem(): string | null {
    return this.deps.cfg.apnsKeyFile ? keyFileProblem(this.deps.cfg.apnsKeyFile) : null;
  }

  async sendTest(text: string): Promise<TestPushResult[]> {
    const devices = this.deps.store.devices();
    const badge = this.sender ? this.badge() : 0;
    const body = preview(text) || TEST_TEXT;
    return Promise.all(
      devices.map(async (device): Promise<TestPushResult> => {
        const base = { deviceId: device.deviceId, env: device.env, token: device.apnsToken };
        const skipped = this.skipReason(device) ?? (device.apnsToken ? null : "no APNs token");
        if (skipped || !this.sender || this.stopped) return { ...base, skipped: skipped ?? "push is off", status: null, reason: null, tokenCleared: false };
        this.deps.store.setDeviceBadge(device.deviceId, badge);
        const delivery = await this.deliver(device, "apns", device.apnsToken!, null, { purpose: "test", badge }, {
          token: device.apnsToken!,
          env: device.env,
          topic: this.deps.cfg.iosBundleId,
          pushType: "alert",
          priority: 10,
          expiration: this.expiration(ALERT_TTL_S),
          payload: { aps: { alert: { title: "Crew", body }, sound: "default", badge }, test: true },
        });
        return { ...base, skipped: null, ...delivery };
      }),
    );
  }

  badge(): number {
    const inputs: BadgeInput[] = this.deps.views().map((view) => {
      const read = this.deps.store.agent(view.id)?.read_message_id ?? 0;
      return { unread: view.unread, attention: view.attention, overlap: this.deps.store.badgeOverlap(view.id, read) };
    });
    return badgeTotal(inputs);
  }

  private expiration(seconds: number): number {
    return Math.floor(this.nowMs() / 1000) + seconds;
  }

  private asleep(): boolean {
    try {
      return this.deps.asleep?.() === true;
    } catch {
      return false;
    }
  }

  private dispatch(plan: PushPlan, quiet = false): void {
    const bundleId = this.deps.cfg.iosBundleId;
    if (plan.type === "voip") {
      for (const device of this.devices()) {
        if (!device.voipToken) continue;
        this.track(
          this.deliver(device, "voip", device.voipToken, plan.agentId, { purpose: plan.purpose, callId: plan.payload.callId }, {
            token: device.voipToken,
            env: device.env,
            topic: `${bundleId}.voip`,
            pushType: "voip",
            priority: 10,
            expiration: this.expiration(VOIP_TTL_S),
            payload: plan.payload,
          }),
        );
      }
      return;
    }
    const badge = this.badge();
    for (const device of this.devices()) {
      if (!device.apnsToken) continue;
      this.deps.store.setDeviceBadge(device.deviceId, badge);
      const detail: Record<string, unknown> = { purpose: plan.purpose, badge, messageId: plan.payload.messageId };
      if (plan.payload.callId) detail.callId = plan.payload.callId;
      if (quiet) detail.quiet = true;
      this.track(
        this.deliver(device, "apns", device.apnsToken, plan.agentId, detail, {
          token: device.apnsToken,
          env: device.env,
          topic: bundleId,
          pushType: "alert",
          priority: 10,
          expiration: this.expiration(ALERT_TTL_S),
          collapseId: plan.collapseId,
          payload: withBadge(plan.payload, badge),
        }),
      );
    }
  }

  scheduleBadge(): void {
    if (!this.sender || this.stopped || this.badgeTimer) return;
    this.badgeTimer = setTimeout(() => {
      this.badgeTimer = null;
      try {
        this.syncBadge();
      } catch (error) {
        this.deps.log("push-error", null, { error: errorText(error) });
      }
    }, this.badgeDelayMs);
    this.badgeTimer.unref?.();
  }

  syncBadge(): void {
    if (!this.sender || this.stopped) return;
    const targets = this.devices().filter((device) => device.apnsToken);
    if (targets.length === 0) return;
    const badge = this.badge();
    for (const device of targets) {
      if (device.lastBadge === badge) continue;
      this.deps.store.setDeviceBadge(device.deviceId, badge);
      this.track(
        this.deliver(device, "apns", device.apnsToken!, null, { purpose: "badge", badge }, {
          token: device.apnsToken!,
          env: device.env,
          topic: this.deps.cfg.iosBundleId,
          pushType: "alert",
          priority: 5,
          expiration: this.expiration(BADGE_TTL_S),
          collapseId: "badge",
          payload: badgePayload(badge),
        }),
      );
    }
  }

  private track(promise: Promise<unknown>): void {
    const settled: Promise<unknown> = promise
      .catch((error) => {
        if (!this.stopped) this.deps.log("push-error", null, { error: errorText(error) });
      })
      .finally(() => this.pending.delete(settled));
    this.pending.add(settled);
  }

  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  private async deliver(device: DeviceRow, kind: "apns" | "voip", token: string, agentId: string | null, detail: Record<string, unknown>, request: ApnsRequest): Promise<Delivery> {
    let result: ApnsResult;
    try {
      result = await this.sender!.send(request);
    } catch (error) {
      result = { status: null, reason: errorText(error).slice(0, 200), apnsId: null };
    }
    const cleared = deadToken(result) && this.deps.store.clearDeviceToken(device.deviceId, kind, token);
    if (result.status !== 200 && kind === "apns") {
      const current = this.deps.store.device(device.deviceId);
      if (current && current.lastBadge === (detail.badge ?? null)) this.deps.store.setDeviceBadge(device.deviceId, null);
    }
    this.deps.log("push", agentId, {
      ...detail,
      pushType: request.pushType,
      device: device.deviceId,
      env: device.env,
      token: tail(token),
      status: result.status,
      reason: result.reason,
      ...(cleared ? { tokenCleared: true } : {}),
    });
    return { status: result.status, reason: result.reason, tokenCleared: cleared };
  }

  stop(): void {
    this.stopped = true;
    if (this.badgeTimer) clearTimeout(this.badgeTimer);
    this.badgeTimer = null;
    this.sender?.close();
  }
}
