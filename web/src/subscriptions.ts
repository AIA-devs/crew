import type { VoiceView } from "./types.ts";

const ROUTE_LABELS = { next: "Next turn", fallback: "Fallback", sub: "Sub-agents", proxy: "Via proxy (possible)" } as const;

export type SubscriptionAccount = {
  id: string;
  name: string;
  driver: string;
  instances: { id: string; name: string; enabled: boolean; proxy?: boolean }[];
  plan: string | null;
  status: "current" | "stale" | "unavailable";
  checkedAt: string | null;
  error: string | null;
  limits: { label: string; usedPercent: number; resetsAt: string | null; scope?: string }[];
  projects: string[];
  routes?: { agentId: string; role: keyof typeof ROUTE_LABELS }[];
};

export type BirdSettings = {
  agentId: string;
  name: string;
  project: string;
  revision: string;
  instanceId: string | null;
  model: string | null;
  nextInstanceId: string | null;
  nextModel: string | null;
  modelChoices: string[];
  voiceId: string | null;
  allowSelfChanges: boolean;
};

export type Subscriptions = { accounts: SubscriptionAccount[]; projectsError?: string; birds: BirdSettings[]; voices: VoiceView[] };
export type BirdChange = { model: string } | { voiceId: string } | { allowSelfChanges: boolean };
export type SubscriptionRequest = { t: "subscriptions.get"; refresh?: boolean } | ({ t: "subscriptions.set"; agentId: string; revision: string } & BirdChange);
export type SubscriptionResponse = { t: "subscriptions.result"; nonce: string; ok: boolean; error?: string } & Partial<Subscriptions>;

export function directInstance(account: SubscriptionAccount, id: string | null) {
  return account.instances.find((instance) => instance.id === id && !instance.proxy);
}

export function instanceName(accounts: SubscriptionAccount[], id: string | null): string {
  if (!id) return "Account unavailable";
  for (const account of accounts) {
    const instance = directInstance(account, id);
    if (instance) return instance.name === id ? id : `${instance.name} (${id})`;
  }
  return id;
}

export function routeLines(account: SubscriptionAccount, birds: Pick<BirdSettings, "agentId" | "name">[]): string[] {
  return Object.entries(ROUTE_LABELS).flatMap(([role, label]) => {
    const ids = new Set((account.routes ?? []).filter((route) => route.role === role).map((route) => route.agentId));
    const names = birds.filter((bird) => ids.has(bird.agentId)).map((bird) => bird.name);
    return names.length ? [`${label} · ${names.join(", ")}`] : [];
  });
}

export function readingStatus(account: SubscriptionAccount, now: number): SubscriptionAccount["status"] {
  if (account.status !== "current") return account.status;
  const checkedAt = Date.parse(account.checkedAt ?? "");
  if (!Number.isFinite(checkedAt) || now - checkedAt > 15 * 60_000 || account.limits.some((limit) => limit.resetsAt && Date.parse(limit.resetsAt) <= now)) return "stale";
  return "current";
}

export function limitTitle(limit: SubscriptionAccount["limits"][number]): string {
  return limit.scope && !limit.label.toLowerCase().includes(limit.scope.toLowerCase()) ? `${limit.label} · ${limit.scope}` : limit.label;
}

function stringOrNull(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function stringList(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function subscriptionsOf(response: SubscriptionResponse): Subscriptions | null {
  const { accounts, birds, voices, projectsError } = response;
  if (projectsError !== undefined && typeof projectsError !== "string") return null;
  if (response.ok !== true || !Array.isArray(accounts) || !Array.isArray(birds) || !Array.isArray(voices)) return null;
  for (const account of accounts) {
    if (!account || typeof account.id !== "string" || !account.id || typeof account.name !== "string" || typeof account.driver !== "string" || !["current", "stale", "unavailable"].includes(account.status) ||
        !stringOrNull(account.plan) || !stringOrNull(account.error) || !stringOrNull(account.checkedAt) || !stringList(account.projects) ||
        (account.routes !== undefined && (!Array.isArray(account.routes) || !account.routes.every((r) => r && typeof r.agentId === "string" && typeof r.role === "string" && Object.hasOwn(ROUTE_LABELS, r.role)))) ||
        !Array.isArray(account.instances) || !account.instances.every((i) => i && typeof i.id === "string" && typeof i.name === "string" && typeof i.enabled === "boolean" && (i.proxy === undefined || typeof i.proxy === "boolean")) ||
        !Array.isArray(account.limits) || !account.limits.every((l) => l && typeof l.label === "string" && Number.isFinite(l.usedPercent) && stringOrNull(l.resetsAt) && (l.scope === undefined || typeof l.scope === "string"))) return null;
  }
  for (const bird of birds) {
    if (!bird || typeof bird.agentId !== "string" || !bird.agentId || typeof bird.name !== "string" || typeof bird.project !== "string" ||
        typeof bird.revision !== "string" || !bird.revision || !stringOrNull(bird.instanceId) || !stringOrNull(bird.model) ||
        !stringOrNull(bird.nextInstanceId) || !stringOrNull(bird.nextModel) || !stringList(bird.modelChoices) ||
        !stringOrNull(bird.voiceId) || typeof bird.allowSelfChanges !== "boolean") return null;
  }
  if (!voices.every((v) => v && typeof v.id === "string" && typeof v.name === "string")) return null;
  return { accounts, birds, voices, projectsError };
}

type Wait = { resolve: (value: Subscriptions) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };

export class SubscriptionRequests {
  private waits = new Map<string, Wait>();

  request(nonce: string, send: () => boolean): Promise<Subscriptions> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(nonce, "No answer from Crew. Refresh to check the settings."), 25_000);
      this.waits.set(nonce, { resolve, reject, timer });
      if (!send()) this.fail(nonce, "No connection to Crew. Reconnect and refresh.");
    });
  }

  private take(nonce: string): Wait | undefined {
    const wait = this.waits.get(nonce);
    if (wait) {
      clearTimeout(wait.timer);
      this.waits.delete(nonce);
    }
    return wait;
  }

  private fail(nonce: string, message: string): void {
    this.take(nonce)?.reject(new Error(message));
  }

  receive(response: SubscriptionResponse): void {
    const wait = this.take(response.nonce);
    if (!wait) return;
    const value = subscriptionsOf(response);
    if (value) wait.resolve(value);
    else wait.reject(new Error(typeof response.error === "string" && response.error || "Crew could not confirm the settings. Refresh to check."));
  }

  dropped(): void {
    for (const nonce of this.waits.keys()) this.fail(nonce, "Connection lost. Refresh to check the settings.");
  }
}
