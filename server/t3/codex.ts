import type { T3UsageSnapshot } from "./types.ts";

export type CodexModel = { slug: string; efforts?: string[] };

type Json = Record<string, unknown>;
function obj(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}

function rows(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

const CODEX_TEXT = /^(?:gpt-(?:[0-9][a-z0-9]*|daybreak|oss)|codex|o[1-9][0-9]*)(?:[.-][a-z0-9]+)*$/;
const EXCLUDED = /(?:^|[.-])(?:claude|audio|tts|realtime|image|embedding|transcribe|whisper|secret|token|sk)(?:[.-]|$)|[a-z0-9]{24}/;
const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);

export function isCodexModelId(slug: string): boolean {
  return slug.length <= 64 && CODEX_TEXT.test(slug) && !EXCLUDED.test(slug);
}

function effortsFor(model: Json, profiles: Json): string[] {
  const { optionDescriptors, optionProfileId } = obj(model.capabilities);
  const profile = typeof optionProfileId === "string" && Object.hasOwn(profiles, optionProfileId) ? profiles[optionProfileId] : undefined;
  const descriptor = rows(optionDescriptors ?? profile).find(option => option.id === "reasoningEffort" && option.type === "select");
  const values = rows(descriptor?.options).map(option => option.id).filter((id): id is string => typeof id === "string" && EFFORTS.has(id));
  return [...new Set(values)];
}

export function codexCatalog(snapshot: T3UsageSnapshot | null): Map<string, CodexModel[]> {
  const catalog = new Map<string, CodexModel[]>();
  const profiles = obj(snapshot?.modelCapabilityProfiles);
  for (const provider of rows(snapshot?.providers)) {
    const id = provider.instanceId;
    if (typeof id !== "string" || !id.trim() || provider.driver !== "codex" || provider.enabled !== true || provider.installed !== true ||
        obj(provider.auth).status !== "authenticated" || provider.status !== "ready" || provider.availability === "unavailable" ||
        provider.supportsTextGeneration === false || provider.modelsRetained || provider.modelsIncomplete) continue;
    const excluded = new Set(rows(provider.updateRequiredModels).map(model => model.slug));
    const choices: CodexModel[] = [];
    for (const model of rows(provider.models)) {
      const slug = model.slug;
      if (typeof slug !== "string" || !isCodexModelId(slug) || excluded.has(slug) ||
          model.isCustom || model.supportsTextGeneration === false || model.enabled === false || model.availability === "unavailable") continue;
      excluded.add(slug);
      const efforts = effortsFor(model, profiles);
      choices.push(efforts.length ? { slug, efforts } : { slug });
    }
    if (choices.length) catalog.set(id, choices);
  }
  return catalog;
}
