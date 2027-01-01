import { createHash } from "node:crypto";
import { codexCatalog } from "./t3/codex.ts";
import { CLAUDE_DRIVER, type T3, type T3Instance, type T3UsageSnapshot } from "./t3/types.ts";
import type { Usage } from "./usage.ts";

export type SubscriptionAccount = {
  id: string;
  name: string;
  driver: string;
  instances: { id: string; name: string; enabled: boolean; proxy?: true; models?: string[] }[];
  plan: string | null;
  status: "current" | "stale" | "unavailable";
  checkedAt: string | null;
  error: string | null;
  limits: { label: string; usedPercent: number; resetsAt: string | null; scope?: string }[];
};

type Json = Record<string, unknown>;
type Instance = SubscriptionAccount["instances"][number];
type Reading = Pick<SubscriptionAccount, "status" | "checkedAt" | "error" | "limits">;
type Candidate = {
  view: SubscriptionAccount;
  identity: string | null;
  workspace: string | null;
};
const STALE_MS = 15 * 60_000;

function obj(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}

function rows(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function safeLabel(value: unknown): string | null {
  const name = text(value);
  if (!name || name.length > 120 || /[@/\\=<>\p{C}]|(?:bearer|password|token|secret)\b|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)|[A-Za-z0-9_-]{40}/iu.test(name)) return null;
  return name;
}

export function safeId(value: unknown): string | null {
  const id = safeLabel(value);
  return id && /^[A-Za-z0-9_.:-]+$/.test(id) ? id : null;
}

export function safeModelId(value: unknown): string | null {
  const simple = safeId(value);
  if (simple || typeof value !== "string") return simple;
  const parts = value.split("/");
  return parts.length === 2 && parts.every(p => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p) && safeId(p))
    ? value : null;
}

export function displayInstanceId(raw: string): string {
  return safeId(raw) === raw ? raw : `~${createHash("sha256").update(raw).digest("hex").slice(0, 20)}`;
}

function providerId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function proxyModelMatches(models: string[], model: string): boolean {
  const plain = model.replace(/\[1m\]$/i, "");
  return models.includes(displayInstanceId(plain)) || models.includes(displayInstanceId(plain.replace(/\([^)]*\)$/, "")));
}

export function instanceApplies(instance: Instance, model?: string | null): boolean {
  return !instance.models || Boolean(model && proxyModelMatches(instance.models, model));
}

function sourceName(value: unknown, source: Json): string | null {
  const label = safeLabel(value);
  if (!label || /\.[a-z0-9]+\b|:\d+|\blocalhost\b/i.test(label)) return null;
  const host = URL.parse(text(source.origin) ?? text(source.endpoint) ?? "")?.hostname;
  return host && label.toLowerCase().includes(host) ? null : label;
}

function proxyLinks(source: Json, account: Json, providers: Map<string, Json>, instances: Map<string, Instance>): Instance[] {
  const origin = text(source.origin);
  if (source.kind !== "cliproxy" || !origin) return [];
  const models = Array.isArray(account.models)
    ? account.models.flatMap(model => typeof model === "string" && model.trim() ? [model.trim()] : [])
    : undefined;
  if (models?.length === 0) return [];
  const links: Instance[] = [];
  for (const [id, provider] of providers) {
    const auth = obj(provider.auth);
    const instance = instances.get(id);
    if (!instance?.enabled || auth.endpoint !== origin || auth.endpointUnknown || auth.status === "unauthenticated" || provider.installed === false) continue;
    if (!models && provider.driver !== account.driver) continue;
    const offered = rows(provider.models).flatMap(model => [model.slug, ...(Array.isArray(model.aliases) ? model.aliases : [])])
      .filter((name): name is string => typeof name === "string").map(displayInstanceId);
    const eligible = models?.filter(model => !offered.length || proxyModelMatches(offered, model)).map(displayInstanceId);
    if (eligible?.length === 0) continue;
    links.push({ ...instance, proxy: true, ...(eligible ? { models: eligible } : {}) });
  }
  return links;
}

function time(value: unknown): string | null {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

function unavailable(error: string, checkedAt: string | null = null): Reading {
  return { status: "unavailable", error, checkedAt, limits: [] };
}

function reading(windows: unknown, checked: unknown, now: number, failed: boolean): Reading {
  const checkedAt = time(checked);
  const items = rows(windows);
  const limits = items.flatMap(window => {
    const { usedPercent } = window;
    if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) return [];
    const label = safeLabel(window.label) ?? "Usage";
    const applicable = [
      ...(Array.isArray(window.modelIds) ? window.modelIds.map(id => safeModelId(id) ?? "Specific model") : []),
      ...(Array.isArray(window.providerIds) ? window.providerIds.map(id => safeId(id) ?? "Specific provider") : []),
    ];
    const scope = applicable.join(", ") || safeLabel(window.scope);
    return [{ label, usedPercent, resetsAt: time(window.resetsAt), ...(scope ? { scope } : {}) }];
  });
  if (!limits.length) return unavailable("No limits reported.", checkedAt);
  const age = checkedAt ? now - Date.parse(checkedAt) : Infinity;
  const error = failed ? "The latest check failed."
    : limits.length !== items.length ? "Some limits are unavailable."
    : age > STALE_MS || age < -60_000 ? "The check time is old or unavailable."
    : limits.some(limit => limit.resetsAt && Date.parse(limit.resetsAt) <= now) ? "A reset has passed since the last check." : null;
  return { status: error ? "stale" : "current", checkedAt, error, limits };
}

function report(limits: Json, now: number, failed = false): Reading {
  if (limits.usageAccessDenied || limits.needsUsageAccess) return unavailable("Usage access is unavailable.");
  const result = reading(limits.windows, limits.checkedAt, now, failed || Boolean(limits.unavailable));
  if (limits.unavailable && !result.limits.length) return unavailable("The provider could not report limits.", result.checkedAt);
  return result;
}

function candidate(view: SubscriptionAccount, auth: Json, limits: Json, profile?: string): Candidate {
  const email = text(auth.email)?.toLowerCase();
  const finger = text(limits.credentialFingerprint);
  const identity = email ? ["email", email] : finger ? ["fingerprint", finger] : profile ? ["profile", profile] : null;
  return { view, identity: identity && JSON.stringify([view.driver, ...identity]), workspace: text(auth.workspaceId) };
}

function combine(candidates: Candidate[]): SubscriptionAccount[] {
  const workspaces = new Map<string, Set<string>>();
  for (const { identity, workspace } of candidates) {
    if (!identity || !workspace) continue;
    if (!workspaces.has(identity)) workspaces.set(identity, new Set());
    workspaces.get(identity)!.add(workspace);
  }
  const accounts = new Map<string, SubscriptionAccount>();
  for (const { view, identity, workspace } of candidates) {
    const matches = identity ? workspaces.get(identity) : undefined;
    const resolved = workspace ?? (matches?.size === 1 ? [...matches][0] : null);
    const key = identity && (resolved || !matches) ? JSON.stringify([identity, resolved]) : view.id;
    const shared = accounts.get(key);
    if (!shared) {
      accounts.set(key, view);
      continue;
    }
    const rank = { current: 2, stale: 1, unavailable: 0 };
    const newer = rank[view.status] > rank[shared.status] || (view.status === shared.status && (view.checkedAt ?? "") > (shared.checkedAt ?? ""));
    const best = newer ? view : shared;
    const instances = new Map(shared.instances.map(instance => [instance.id, instance]));
    for (const instance of view.instances) {
      const current = instances.get(instance.id);
      if (!current || !instance.proxy) instances.set(instance.id, instance);
      else if (current.proxy && current.models) {
        instances.set(instance.id, { ...instance, models: instance.models && [...new Set([...current.models, ...instance.models])] });
      }
    }
    accounts.set(key, {
      ...best, id: shared.id, name: shared.name,
      instances: [...instances.values()],
      plan: best.plan ?? shared.plan ?? view.plan,
    });
  }
  return [...accounts.values()];
}

export async function providerModels(t3: T3) {
  try {
    return codexCatalog(await t3.cachedProviderModels?.() ?? null);
  } catch {
    return codexCatalog(null);
  }
}

export async function subscriptionAccounts(t3: T3, usage: Usage, options: { fake?: boolean; catalog?(models: ReturnType<typeof codexCatalog>): void } = {}): Promise<SubscriptionAccount[]> {
  let snapshot: T3UsageSnapshot | null = null;
  let configured: T3Instance[] = [];
  try {
    configured = t3.instances?.(null, true) ?? [];
  } catch {}
  if (usage.enabled && !options.fake) {
    try {
      snapshot = await t3.cachedProviderUsage?.() ?? null;
    } catch {}
  }
  if (snapshot) options.catalog?.(codexCatalog(snapshot));
  const providers = new Map<string, Json>();
  const inventory = new Map(configured.map(item => [item.id, item]));
  for (const provider of rows(snapshot?.providers)) {
    const id = providerId(provider.instanceId);
    if (!id) continue;
    providers.set(id, provider);
    if (!inventory.has(id) && provider.enabled === true) {
      inventory.set(id, { id, driver: text(provider.driver) ?? "Provider", name: safeLabel(provider.displayName) ?? id, home: null });
    }
  }

  const now = usage.now();
  const candidates: Candidate[] = [];
  const instances = new Map<string, Instance>();
  const nextId = () => `account-${candidates.length + 1}`;
  for (const item of inventory.values()) {
    const provider = providers.get(item.id);
    const auth = obj(provider?.auth);
    const limits = obj(provider?.usageLimits);
    const id = displayInstanceId(item.id);
    const driver = safeId(item.driver) ?? "Provider";
    const name = item.name === item.id ? id : safeLabel(item.name) ?? id;
    const enabled = (item.enabled !== false || item.activeInProject === true) && provider?.enabled !== false;
    const denied = item.usageDenied || limits.usageAccessDenied || limits.needsUsageAccess;
    const disabled = !enabled ? "Disabled in T3." : !usage.enabled ? "Usage checks are off."
      : denied ? "Usage access is unavailable." : auth.status === "unauthenticated" ? "Sign-in required."
      : provider?.installed === false ? "Provider is not installed." : null;
    let profile: string | undefined;
    let state: Reading;
    if (disabled) state = unavailable(disabled);
    else if (provider?.usageLimits) state = report(limits, now);
    else if (driver === CLAUDE_DRIVER && !item.customAuth && !provider && configured.includes(item)) {
      const { key, meter } = usage.claudeProfile(item.home);
      profile = key;
      state = meter ? reading(meter.limits, meter.checkedAt, now, Boolean(meter.error)) : unavailable("No Claude reading available.");
    } else state = unavailable("No limits available.");
    const instance = { id, name, enabled };
    if (!denied) instances.set(item.id, instance);
    const view = { id: nextId(), driver, name, plan: safeLabel(auth.label), instances: [instance], ...state };
    candidates.push(disabled ? { view, identity: null, workspace: null } : candidate(view, auth, limits, profile));
  }

  for (const source of rows(snapshot?.sources)) {
    const title = sourceName(source.label, source) ?? "Usage source";
    const accounts = rows(source.accounts);
    const quotas = rows(source.quotaAccounts);
    for (const account of accounts) {
      const driver = safeId(account.driver);
      if (!driver) continue;
      const limits = obj(account.usageLimits);
      const name = `${title} · ${driver} ${candidates.length + 1}`;
      const links = proxyLinks(source, account, providers, instances);
      const view = { id: nextId(), name, driver, plan: safeLabel(account.plan), instances: links, ...report(limits, now, Boolean(source.error)) };
      candidates.push(candidate(view, account, limits));
    }
    for (const quota of quotas) {
      const linked = instances.get(providerId(quota.providerInstanceId) ?? "");
      const name = sourceName(quota.label, source) ?? title;
      const view = { id: nextId(), name, driver: "Quota", plan: null, instances: linked ? [linked] : [], ...reading(quota.windows, source.checkedAt, now, Boolean(source.error)) };
      candidates.push({ view, identity: null, workspace: null });
    }
    if (!accounts.length && !quotas.length) {
      const state = unavailable(source.error ? "Could not read quota source." : "No accounts reported.", time(source.checkedAt));
      candidates.push({ view: { id: nextId(), name: title, driver: "Quota", plan: null, instances: [], ...state }, identity: null, workspace: null });
    }
  }
  return combine(candidates);
}
