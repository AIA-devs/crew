import { createHash, randomUUID } from "node:crypto";
import { displayInstanceId, instanceApplies, providerModels, safeModelId, safeLabel, subscriptionAccounts, type SubscriptionAccount } from "./accounts.ts";
import type { Agents, ModelCatalog } from "./agents.ts";
import type { Store } from "./store.ts";
import { threadGone, type T3, type ProjectRoute } from "./t3/types.ts";
import type { Usage } from "./usage.ts";
import { voiceViews, type VoiceView } from "./voice/voices.ts";

type BirdSettings = {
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

type BirdRoute = { agentId: string; role: "next" | "fallback" | "sub" | "proxy" };
type UsageRoute = { project: string; model?: string | null; agentId?: string; role?: BirdRoute["role"] };
type AccountView = SubscriptionAccount & { projects: string[]; routes: BirdRoute[] };

function accountView(account: SubscriptionAccount, byInstance: Map<string, UsageRoute[]>): AccountView {
  const projects = new Set<string>();
  const routes = new Map<string, BirdRoute>();
  const instances = account.instances.map(({ models: _models, ...instance }) => instance);
  for (const instance of account.instances) {
    for (const route of byInstance.get(instance.id) ?? []) {
      if (!instanceApplies(instance, route.model)) continue;
      projects.add(route.project);
      const role = instance.proxy ? "proxy" : route.role;
      if (role && route.agentId) routes.set(`${role}:${route.agentId}`, { agentId: route.agentId, role });
    }
  }
  return { ...account, instances, projects: [...projects].sort(), routes: [...routes.values()] };
}

export type SubscriptionResult =
  | { ok: false; error: string }
  | { ok: true; accounts: AccountView[]; projectsError?: string; birds: BirdSettings[]; voices: VoiceView[] };

type Deps = { agents: Agents; t3: T3; store: Store; usage: Usage; fake: boolean };
type Request = Record<string, unknown>;
const INVALID = "Choose one model, voice or permission for one bird.";
const CONFLICT = "This bird’s settings changed. Refresh and try again.";

export class Subscriptions {
  private readonly deps: Deps;
  private readonly server = randomUUID();
  private reading: Promise<{ accounts: SubscriptionAccount[]; catalog: ModelCatalog }> | null = null;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  private bird(agentId: string, catalog: ModelCatalog): { view: BirdSettings; rawModel: string | null } {
    const { agents, t3 } = this.deps;
    const row = agents.row(agentId);
    const agent = agents.config(agentId);
    const threadId = row.stale ? null : row.current_thread_id;
    let instanceId: string | null = null;
    let rawModel: string | null = null;
    let readable = true;
    if (threadId) {
      try {
        const thread = t3.thread(threadId);
        if (thread && !threadGone(thread)) {
          const id = thread.selection?.instanceId ?? t3.ranOn?.(threadId);
          if (id) instanceId = displayInstanceId(id);
          rawModel = thread.selection?.model || thread.model || null;
        } else readable = false;
      } catch {
        readable = false;
      }
    }
    const nextModel = agent.sourceThreadId ? null : safeModelId(agents.modelFor(agentId));
    const modelChoices = readable ? agents.modelChoices(agentId, catalog) : [];
    const next = readable && nextModel ? agents.nextInstance(agentId) : null;
    const provider = next ? agents.projectInstances(agentId, threadId)?.find(item => item.id === next) : null;
    const settings = {
      agentId, name: agents.displayName(agentId), project: agent.name,
      instanceId, model: safeModelId(rawModel),
      nextInstanceId: next && nextModel && agents.canUseModel(agentId, provider ?? undefined, nextModel) ? displayInstanceId(next) : null,
      nextModel, modelChoices,
      voiceId: agents.voiceId(agentId, row),
      allowSelfChanges: agents.allowSelfChanges(agentId),
    };
    const revision = createHash("sha256").update(JSON.stringify([this.server, threadId, settings])).digest("hex");
    return { view: { ...settings, revision }, rawModel };
  }

  private change(frame: Request, catalog: ModelCatalog): string | null {
    const { agents } = this.deps;
    const { agentId, revision, model, voiceId, allowSelfChanges } = frame;
    if (typeof agentId !== "string" || typeof revision !== "string") return INVALID;
    if (!agents.has(agentId)) return "This bird is no longer available. Refresh the list.";
    const keys = Object.keys(frame).filter(key => !["t", "nonce", "agentId", "revision"].includes(key));
    if (keys.length !== 1) return INVALID;
    const { view: current } = this.bird(agentId, catalog);
    if (revision !== current.revision) return CONFLICT;
    if (keys[0] === "model" && typeof model === "string") {
      if (!current.modelChoices.includes(model)) return "That model is unavailable for this bird. Refresh the list.";
      agents.setModel(agentId, model, catalog);
    } else if (keys[0] === "voiceId" && typeof voiceId === "string") {
      if (!agents.voices.some(voice => voice.id === voiceId)) return "That voice is unavailable. Refresh the list.";
      agents.setVoice(agentId, voiceId);
    } else if (keys[0] === "allowSelfChanges" && typeof allowSelfChanges === "boolean") {
      agents.setAllowSelfChanges(agentId, allowSelfChanges);
    } else return INVALID;
    return null;
  }

  private async read() {
    const { agents, t3, usage, fake } = this.deps;
    let catalog: ModelCatalog | undefined;
    const accounts = await subscriptionAccounts(t3, usage, { fake, catalog: models => { catalog = models; } });
    if (!catalog && agents.list.some(agent => agents.isCodex(agent.id))) catalog = await providerModels(t3);
    return { accounts, catalog: catalog ?? new Map() };
  }

  private view(accounts: SubscriptionAccount[], catalog: ModelCatalog): SubscriptionResult {
    const { agents, t3, store } = this.deps;
    const birds: BirdSettings[] = [];
    const byInstance = new Map<string, UsageRoute[]>();
    const add = (id: string | null, route: UsageRoute) => {
      if (!id) return;
      if (!byInstance.has(id)) byInstance.set(id, []);
      byInstance.get(id)!.push(route);
    };
    let routes: ProjectRoute[] = [];
    let projectsError: string | undefined;
    try {
      routes = t3.projectRoutes?.() ?? [];
      if (t3.instances?.() === null) projectsError = "T3 settings unavailable. Some project routes may be missing.";
    } catch {
      projectsError = "T3 project list unavailable. Showing known Crew routes.";
    }
    const names = new Map<string, string>();
    for (const route of routes) {
      const project = safeLabel(route.name);
      if (!project) continue;
      names.set(route.root, project);
      if (route.instanceId) add(displayInstanceId(route.instanceId), { project, model: route.model });
    }
    for (const agent of agents.list) {
      const { view: bird, rawModel } = this.bird(agent.id, catalog);
      const { agentId, instanceId, nextInstanceId, nextModel } = bird;
      const project = names.get(agent.projectRoot) ?? agent.name;
      bird.project = project;
      birds.push(bird);
      add(instanceId, { project, agentId, model: rawModel });
      if (nextInstanceId !== instanceId || nextModel !== bird.model) {
        add(nextInstanceId, { project, agentId, model: nextModel, role: nextInstanceId !== instanceId ? "next" : undefined });
      }
      if (agent.sourceThreadId) continue;
      for (const raw of agents.eligibleInstances(agentId, "agent")) {
        const id = displayInstanceId(raw);
        if (id !== instanceId && id !== nextInstanceId) add(id, { project, agentId, model: nextModel, role: "fallback" });
      }
      for (const raw of agents.eligibleInstances(agentId, "sub")) {
        add(displayInstanceId(raw), { project, agentId, role: "sub" });
      }
    }
    for (const sub of store.activeSubs()) {
      if (!agents.has(sub.agent_id)) continue;
      const project = names.get(sub.project_root) ?? agents.config(sub.agent_id).name;
      const instance = agents.ranOn(sub.thread_id) ?? sub.provider;
      if (instance) add(displayInstanceId(instance), { project, agentId: sub.agent_id, model: sub.model, role: "sub" });
    }
    return {
      ok: true, birds, voices: voiceViews(agents.voices), projectsError,
      accounts: accounts.map(account => accountView(account, byInstance)),
    };
  }

  async request(frame: Request): Promise<SubscriptionResult> {
    if (frame.t !== "subscriptions.get" && frame.t !== "subscriptions.set") return { ok: false, error: INVALID };
    if (frame.t === "subscriptions.get" && frame.refresh === true) await this.deps.usage.refresh({ claudeOnly: true });
    this.reading ??= this.read().finally(() => { this.reading = null; });
    const { accounts, catalog } = await this.reading;
    if (frame.t === "subscriptions.set") {
      const error = this.change(frame, catalog);
      if (error) return { ok: false, error };
    }
    return this.view(accounts, catalog);
  }
}
