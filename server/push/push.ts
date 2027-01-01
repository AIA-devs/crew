import type { Config } from "../config.ts";
import { errorText } from "../errors.ts";
import type { DeviceEnv, DeviceRow, LiveCardRow, Message, Store } from "../store.ts";
import type { AgentView } from "../supervisor.ts";
import type { CallView } from "../voice/call.ts";
import { ApnsClient, type ApnsRequest, type ApnsResult, type BroadcastRequest, type ChannelResult, deadToken } from "./apns.ts";
import {
  CARD_BROADCAST_TTL_S,
  CARD_LIMITS,
  CARD_RESTART_MS,
  CARD_START_TTL_S,
  type CardAlert,
  cardAlert,
  type CardDecision,
  type CardDeck,
  cardDeck,
  type CardPayload,
  type CardTrigger,
  deckAlert,
  EMPTY_DECK,
  endPayload,
  nextTimestamp,
  planCard,
  startPayload,
  updatePayload,
} from "./cards.ts";
import { keyFileProblem } from "./keys.ts";
import { ALERT_SOUND, type BadgeInput, badgePayload, badgeTotal, bystanders, type ClientState, hushed, JUST_LEFT_MS, justLeft, planFrame, plainText, preview, type PushPlan, suppressors, withBadge } from "./policy.ts";

export type PushSender = {
  send(request: ApnsRequest): Promise<ApnsResult>;
  broadcast(request: BroadcastRequest): Promise<ApnsResult>;
  createChannel(env: DeviceEnv, bundleId: string): Promise<ChannelResult>;
  deleteChannel(env: DeviceEnv, bundleId: string, channelId: string): Promise<ApnsResult>;
  close(): void;
};

export type PushDeps = {
  cfg: Pick<Config, "apnsKeyFile" | "apnsKeyId" | "apnsTeamId" | "apnsHost" | "iosBundleId" | "liveCards"> & Partial<Pick<Config, "pushJustLeft" | "pushJustLeftMs" | "environmentName" | "environments">>;
  store: Store;
  views(): AgentView[];
  agentName(agentId: string): string;
  clients(): Iterable<ClientState>;
  leftAt?(): number | null;
  asleep?(): boolean;
  log(kind: string, agentId: string | null, detail: unknown): void;
  now?(): Date;
  badgeDelayMs?: number;
  testCardMs?: number;
  sender?: PushSender;
};

export type PushStatus = { enabled: boolean; missing: string[] };

export type Delivery = { status: number | null; reason: string | null; tokenCleared: boolean };

export type TestPushResult = { deviceId: string; env: DeviceEnv; token: string | null; skipped: string | null } & Delivery;

export type TestCardResult = TestPushResult & { noChannel: boolean };

export const TEST_TEXT = "Test notification from Crew";

export const TEST_CARD_TEXT = "Test question from Crew";

const TEST_CARD_RECOMMENDATION = "Looks good";

const TEST_CARD_OPTIONS = ["Looks good", "Not now", "Let me think it over and ask me again tomorrow morning"];

export const TEST_CARD_MS = 120_000;

const ENVS: DeviceEnv[] = ["sandbox", "production"];

type AlertPlan = Extract<PushPlan, { type: "alert" }>;

type ActiveCard = LiveCardRow & { channelId: string; lastStartAt: string };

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
  private readonly cardChains = new Map<DeviceEnv, Promise<void>>();
  private readonly cardTimers = new Map<DeviceEnv, ReturnType<typeof setTimeout>>();
  private readonly testTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly testCardMs: number;
  private stopped = false;

  constructor(deps: PushDeps) {
    this.deps = deps;
    this.status = pushStatus(deps.cfg);
    this.badgeDelayMs = deps.badgeDelayMs ?? 3000;
    this.testCardMs = deps.testCardMs ?? TEST_CARD_MS;
    const cfg = deps.cfg;
    this.sender = this.status.enabled
      ? (deps.sender ?? new ApnsClient({ keyFile: cfg.apnsKeyFile!, keyId: cfg.apnsKeyId!, teamId: cfg.apnsTeamId!, host: cfg.apnsHost }, { now: () => this.nowMs() }))
      : null;
    this.lastMessageId = deps.store.maxMessageId();
  }

  get enabled(): boolean {
    return this.sender !== null;
  }

  get liveCards(): boolean {
    return this.deps.cfg.liveCards;
  }

  get cardsOn(): boolean {
    return this.sender !== null && this.liveCards;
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
    const f = frame as { t?: unknown; call?: CallView; message?: Message };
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
    if (!this.sender) {
      for (const plan of plans) if (plan.type === "voip") this.ringSkipped(plan, null, "push is off");
      return;
    }
    let carded = false;
    for (const plan of plans) {
      const clients = [...this.deps.clients()];
      const now = this.nowMs();
      const messageId = plan.type === "alert" ? plan.payload.messageId : null;
      const by = suppressors(plan, clients, now);
      if (by.length > 0) {
        this.deps.log("push-suppressed", plan.agentId, { purpose: plan.purpose, messageId, by });
        continue;
      }
      const others = bystanders(plan, clients, now);
      const left = justLeft(plan, clients, this.deps.leftAt?.() ?? null, now, this.deps.cfg.pushJustLeft ?? "quiet", this.deps.cfg.pushJustLeftMs ?? JUST_LEFT_MS);
      if (left.mode === "hold") {
        this.deps.log("push-suppressed", plan.agentId, { purpose: plan.purpose, messageId, by: [], leftAgoMs: left.agoMs, clients: others });
        continue;
      }
      const note: Record<string, unknown> = plan.type === "alert" && plan.suppressible ? { clients: others } : {};
      if (left.mode === "quiet") note.leftAgoMs = left.agoMs;
      const quiet = this.asleep() || left.mode === "quiet" ? hushed(plan) : plan;
      if (this.cardsOn && quiet.type === "alert" && quiet.purpose === "question") {
        this.cardQuestion(quiet, quiet !== plan, note);
        carded = true;
        continue;
      }
      this.dispatch(quiet, quiet !== plan, undefined, note);
    }
    if (!carded && this.cardsOn && f?.t === "message" && f.message?.kind === "question") this.syncCards();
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

  cardSkipReason(device: DeviceRow): string | null {
    const skipped = this.skipReason(device);
    if (skipped) return skipped;
    if (!this.deps.cfg.liveCards) return "cards off (CREW_LIVE_CARDS=off)";
    if (!device.liveActivityToken) return "no Live Activity token";
    if (device.liveActivities === false) return "Live Activities are off on the iPhone";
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
          payload: { aps: { alert: { title: "Crew", body }, sound: ALERT_SOUND, badge }, test: true },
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

  private dispatch(plan: PushPlan, quiet = false, targets?: DeviceRow[], note: Record<string, unknown> = {}): void {
    const bundleId = this.deps.cfg.iosBundleId;
    if (plan.type === "voip") {
      const { environments, environmentName } = this.deps.cfg;
      const home = environments?.find((env) => env.name === environmentName);
      const payload = home ? { ...plan.payload, serverOrigin: new URL(home.url).origin } : plan.payload;
      const devices = this.devices();
      if (devices.length === 0) this.ringSkipped(plan, null, "no device gets pushes");
      for (const device of devices) {
        if (!device.voipToken) {
          this.ringSkipped(plan, device, "no VoIP token");
          continue;
        }
        this.track(
          this.deliver(device, "voip", device.voipToken, plan.agentId, { purpose: plan.purpose, callId: plan.payload.callId }, {
            token: device.voipToken,
            env: device.env,
            topic: `${bundleId}.voip`,
            pushType: "voip",
            priority: 10,
            expiration: this.expiration(VOIP_TTL_S),
            payload,
          }),
        );
      }
      return;
    }
    const devices = (targets ?? this.devices()).filter((device) => device.apnsToken);
    if (devices.length === 0) return;
    const badge = this.badge();
    for (const device of devices) {
      if (!device.apnsToken) continue;
      this.deps.store.setDeviceBadge(device.deviceId, badge);
      const detail: Record<string, unknown> = { purpose: plan.purpose, badge, messageId: plan.payload.messageId };
      if (plan.payload.callId) detail.callId = plan.payload.callId;
      if (quiet) detail.quiet = true;
      Object.assign(detail, note);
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

  private ringSkipped(plan: Extract<PushPlan, { type: "voip" }>, device: DeviceRow | null, why: string): void {
    const where = device ? { device: device.deviceId, env: device.env } : { device: null };
    this.deps.log("push-skipped", plan.agentId, { purpose: plan.purpose, callId: plan.payload.callId, ...where, why });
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

  private async deliver(device: DeviceRow, kind: "apns" | "voip" | "liveactivity", token: string, agentId: string | null, detail: Record<string, unknown>, request: ApnsRequest): Promise<Delivery> {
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

  start(): void {
    if (!this.cardsOn || this.stopped) return;
    this.ageCards();
  }

  ageCards(): void {
    if (!this.cardsOn || this.stopped) return;
    for (const env of ENVS) if (this.activeCard(env)) this.cardOp(env, () => this.refreshCard(env, "age"));
  }

  private syncCards(): void {
    for (const env of ENVS) this.cardOp(env, () => this.refreshCard(env, "change"));
  }

  private cardQuestion(plan: AlertPlan, quiet: boolean, note: Record<string, unknown> = {}): void {
    const devices = this.devices();
    const cards = devices.filter((device) => this.cardSkipReason(device) === null);
    this.dispatch(plan, quiet, devices.filter((device) => !cards.includes(device)), note);
    for (const env of ENVS) {
      const group = cards.filter((device) => device.env === env);
      if (group.length > 0) this.cardOp(env, () => this.questionCard(env, plan, quiet, group, note));
      else this.cardOp(env, () => this.refreshCard(env, "change"));
    }
  }

  private cardOp(env: DeviceEnv, run: () => Promise<void>): void {
    const previous = this.cardChains.get(env) ?? Promise.resolve();
    const next = previous
      .then(() => (this.stopped ? undefined : run()))
      .catch((error) => {
        if (!this.stopped) this.deps.log("push-error", null, { error: errorText(error) });
      });
    this.cardChains.set(env, next);
    this.track(next);
  }

  private activeCard(env: DeviceEnv): ActiveCard | null {
    const row = this.deps.store.liveCard(env);
    if (!row || row.endedAt || !row.channelId || !row.lastStartAt) return null;
    return { ...row, channelId: row.channelId, lastStartAt: row.lastStartAt };
  }

  private deck(): CardDeck {
    const messages = this.deps.views().flatMap((view) => this.deps.store.openQuestions(view.id));
    return cardDeck(messages, (agentId) => this.deps.agentName(agentId));
  }

  private plan(active: ActiveCard | null, deck: CardDeck, trigger: CardTrigger): CardDecision {
    return planCard({ active: active ? { lastStartAt: Date.parse(active.lastStartAt), content: active.content } : null, deck, now: this.nowMs(), trigger });
  }

  private async questionCard(env: DeviceEnv, plan: AlertPlan, quiet: boolean, devices: DeviceRow[], note: Record<string, unknown> = {}): Promise<void> {
    const active = this.activeCard(env);
    const deck = this.deck();
    const decision = this.plan(active, deck, "question");
    const alert = cardAlert(plan.payload.aps.alert.title, plan.payload.aps.alert.body, !quiet);
    const detail: Record<string, unknown> = { messageId: plan.payload.messageId };
    if (quiet) detail.quiet = true;
    Object.assign(detail, note);
    let missed: DeviceRow[] = [];
    if (decision.kind === "update" && active) {
      const shown = await this.updateCard(env, active, deck, alert, plan.agentId, detail);
      missed = shown ? devices.filter((device) => !active.devices.includes(device.deviceId)) : devices;
    } else if (decision.kind === "start") missed = await this.startCard(env, devices, deck, alert, active, plan.agentId, detail);
    else if (decision.kind === "end" && active) await this.endCard(env, active);
    if (missed.length > 0 && !this.stopped) this.dispatch(plan, quiet, missed, note);
  }

  private async refreshCard(env: DeviceEnv, trigger: "change" | "age"): Promise<void> {
    const active = this.activeCard(env);
    if (!active) return;
    const deck = this.deck();
    const decision = this.plan(active, deck, trigger);
    if (decision.kind === "end") await this.endCard(env, active);
    else if (decision.kind === "update") await this.updateCard(env, active, deck, null, null, {});
    else if (decision.kind === "start") {
      const devices = this.devices().filter((device) => device.env === env && this.cardSkipReason(device) === null);
      await this.startCard(env, devices, deck, deckAlert(deck), active, null, { silent: true });
    }
    if (trigger === "age") this.scheduleCard(env);
  }

  private async startCard(env: DeviceEnv, devices: DeviceRow[], deck: CardDeck, alert: CardAlert, previous: ActiveCard | null, agentId: string | null, detail: Record<string, unknown>): Promise<DeviceRow[]> {
    if (previous) await this.endCard(env, previous);
    if (devices.length === 0 || this.stopped) return devices;
    const channelId = (await this.createChannel(env)).channelId;
    if (!channelId) return devices;
    const timestamp = this.timestamp(env);
    const payload = startPayload(deck, alert, channelId, timestamp);
    const results = await Promise.all(
      devices.map((device) => this.deliver(device, "liveactivity", device.liveActivityToken!, agentId, { purpose: "card-start", channel: tail(channelId), total: deck.total, ...detail }, this.startRequest(device, payload))),
    );
    const reached = devices.filter((_, index) => results[index]!.status === 200);
    const now = this.nowIso();
    const startedAt = previous?.startedAt ?? now;
    if (reached.length === 0) {
      await this.deleteChannel(env, channelId);
      this.deps.store.saveLiveCard({ env, channelId, startedAt, lastStartAt: now, lastTimestamp: timestamp, content: EMPTY_DECK, devices: [], endedAt: now });
      return devices;
    }
    this.deps.store.saveLiveCard({ env, channelId, startedAt, lastStartAt: now, lastTimestamp: timestamp, content: deck, devices: reached.map((device) => device.deviceId), endedAt: null });
    this.scheduleCard(env);
    return devices.filter((device) => !reached.includes(device));
  }

  private async updateCard(env: DeviceEnv, active: ActiveCard, deck: CardDeck, alert: CardAlert | null, agentId: string | null, detail: Record<string, unknown>): Promise<boolean> {
    const timestamp = this.timestamp(env);
    const result = await this.broadcastCard(env, active.channelId, agentId, { purpose: "card-update", total: deck.total, ...(alert ? { alert: true } : {}), ...detail }, updatePayload(deck, timestamp, alert));
    const shown = result.status === 200;
    this.deps.store.saveLiveCard({ ...active, lastTimestamp: timestamp, content: shown ? deck : active.content });
    return shown;
  }

  private async endCard(env: DeviceEnv, active: ActiveCard): Promise<void> {
    const timestamp = this.timestamp(env);
    await this.broadcastCard(env, active.channelId, null, { purpose: "card-end" }, endPayload(timestamp, this.nowMs()));
    await this.deleteChannel(env, active.channelId);
    this.deps.store.saveLiveCard({ ...active, lastTimestamp: timestamp, content: EMPTY_DECK, devices: [], endedAt: this.nowIso() });
    this.clearCardTimer(env);
  }

  private timestamp(env: DeviceEnv): number {
    return nextTimestamp(this.nowMs(), this.deps.store.liveCard(env)?.lastTimestamp ?? 0);
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private startRequest(device: DeviceRow, payload: CardPayload): ApnsRequest {
    return {
      token: device.liveActivityToken!,
      env: device.env,
      topic: `${this.deps.cfg.iosBundleId}.push-type.liveactivity`,
      pushType: "liveactivity",
      priority: 10,
      expiration: this.expiration(CARD_START_TTL_S),
      payload,
    };
  }

  private async broadcastCard(env: DeviceEnv, channelId: string, agentId: string | null, detail: Record<string, unknown>, payload: CardPayload): Promise<ApnsResult> {
    let result: ApnsResult;
    try {
      result = await this.sender!.broadcast({ env, bundleId: this.deps.cfg.iosBundleId, channelId, priority: 10, expiration: this.expiration(CARD_BROADCAST_TTL_S), payload });
    } catch (error) {
      result = { status: null, reason: errorText(error).slice(0, 200), apnsId: null };
    }
    this.deps.log("push", agentId, { ...detail, pushType: "liveactivity", env, channel: tail(channelId), status: result.status, reason: result.reason });
    return result;
  }

  private async createChannel(env: DeviceEnv): Promise<ChannelResult> {
    let result: ChannelResult;
    try {
      result = await this.sender!.createChannel(env, this.deps.cfg.iosBundleId);
    } catch (error) {
      result = { status: null, reason: errorText(error).slice(0, 200), apnsId: null, channelId: null };
    }
    const created = result.status !== null && result.status >= 200 && result.status < 300 && result.channelId !== null;
    const outcome: ChannelResult = created ? result : { ...result, channelId: null, reason: result.reason ?? (result.status !== null && result.status < 300 ? "no channel id" : null) };
    this.deps.log("push", null, { purpose: "card-channel", action: "create", env, channel: outcome.channelId ? tail(outcome.channelId) : null, status: outcome.status, reason: outcome.reason });
    return outcome;
  }

  private async deleteChannel(env: DeviceEnv, channelId: string): Promise<void> {
    let result: ApnsResult;
    try {
      result = await this.sender!.deleteChannel(env, this.deps.cfg.iosBundleId, channelId);
    } catch (error) {
      result = { status: null, reason: errorText(error).slice(0, 200), apnsId: null };
    }
    this.deps.log("push", null, { purpose: "card-channel", action: "delete", env, channel: tail(channelId), status: result.status, reason: result.reason });
  }

  private scheduleCard(env: DeviceEnv): void {
    this.clearCardTimer(env);
    const active = this.activeCard(env);
    if (!active || this.stopped) return;
    const delay = Math.max(1000, Date.parse(active.lastStartAt) + CARD_RESTART_MS - this.nowMs());
    const timer = setTimeout(() => {
      this.cardTimers.delete(env);
      this.cardOp(env, () => this.refreshCard(env, "age"));
    }, delay);
    timer.unref?.();
    this.cardTimers.set(env, timer);
  }

  private clearCardTimer(env: DeviceEnv): void {
    const timer = this.cardTimers.get(env);
    if (timer) clearTimeout(timer);
    this.cardTimers.delete(env);
  }

  async sendTestCard(text: string): Promise<TestCardResult[]> {
    const devices = this.deps.store.devices();
    const askedAt = Math.floor(this.nowMs() / 1000);
    const question = preview(plainText(text), CARD_LIMITS.question) || TEST_CARD_TEXT;
    const deck: CardDeck = {
      total: 1,
      questions: [{ agentId: "crew", agentName: "Crew", questionId: "test", messageId: 0, task: "Test", question, recommendation: TEST_CARD_RECOMMENDATION, options: TEST_CARD_OPTIONS, urgent: false, askedAt, test: true }],
    };
    const alert = cardAlert("Crew", preview(plainText(text)) || TEST_CARD_TEXT, true);
    const results = new Map<DeviceRow, TestCardResult>();
    for (const device of devices) {
      const skipped = this.cardSkipReason(device) ?? (this.sender && !this.stopped ? null : "push is off");
      results.set(device, { deviceId: device.deviceId, env: device.env, token: device.liveActivityToken, skipped, status: null, reason: null, tokenCleared: false, noChannel: false });
    }
    for (const env of ENVS) {
      const targets = devices.filter((device) => device.env === env && results.get(device)!.skipped === null);
      if (targets.length === 0) continue;
      const channel = await this.createChannel(env);
      const channelId = channel.channelId;
      if (!channelId) {
        for (const device of targets) results.set(device, { ...results.get(device)!, status: channel.status, reason: channel.reason, noChannel: true });
        continue;
      }
      const payload = startPayload(deck, alert, channelId, askedAt);
      const deliveries = await Promise.all(targets.map((device) => this.deliver(device, "liveactivity", device.liveActivityToken!, null, { purpose: "card-test", channel: tail(channelId), total: deck.total }, this.startRequest(device, payload))));
      targets.forEach((device, index) => results.set(device, { ...results.get(device)!, ...deliveries[index]! }));
      if (!deliveries.some((delivery) => delivery.status === 200)) {
        await this.deleteChannel(env, channelId);
        continue;
      }
      const timer = setTimeout(() => {
        this.testTimers.delete(timer);
        this.cardOp(env, async () => {
          await this.broadcastCard(env, channelId, null, { purpose: "card-end", test: true }, endPayload(nextTimestamp(this.nowMs(), askedAt), this.nowMs()));
          await this.deleteChannel(env, channelId);
        });
      }, this.testCardMs);
      timer.unref?.();
      this.testTimers.add(timer);
    }
    return devices.map((device) => results.get(device)!);
  }

  stop(): void {
    this.stopped = true;
    if (this.badgeTimer) clearTimeout(this.badgeTimer);
    this.badgeTimer = null;
    for (const timer of this.cardTimers.values()) clearTimeout(timer);
    this.cardTimers.clear();
    for (const timer of this.testTimers) clearTimeout(timer);
    this.testTimers.clear();
    this.sender?.close();
  }
}
