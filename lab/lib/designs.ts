import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const labDir = join(here, "..");
const repoDir = join(labDir, "..");

export type DesignId = "A" | "B" | "C1" | "C2" | "D" | "F";

export type Policy = {
  id: DesignId;
  label: string;
  layout: "v0" | "lazy";
  extraCommands: string[];
  headerTime: boolean;
  carryPending: boolean;
  tail: number;
  resetTokens: number;
  gapRefreshMinutes: number | null;
  gapCheckpoint: boolean;
  gapMinTokens: number;
  keepWarmMinutes: number;
  night: "v0" | "stale" | "checkpoint";
  eagerReset: boolean;
  topicMode: "none" | "switch" | "desks" | "tags";
};

export const POLICIES: Record<DesignId, Policy> = {
  A: { id: "A", label: "A · v0: one long context", layout: "v0", extraCommands: [], headerTime: false, carryPending: false, tail: 30, resetTokens: 200000, gapRefreshMinutes: null, gapCheckpoint: false, gapMinTokens: 0, keepWarmMinutes: 0, night: "v0", eagerReset: true, topicMode: "none" },
  B: { id: "B", label: "B · lazy memory, refresh when cold", layout: "lazy", extraCommands: [], headerTime: true, carryPending: true, tail: 8, resetTokens: 120000, gapRefreshMinutes: 60, gapCheckpoint: false, gapMinTokens: 0, keepWarmMinutes: 0, night: "stale", eagerReset: false, topicMode: "none" },
  C1: { id: "C1", label: "C1 · one topic per context, compress on switch", layout: "lazy", extraCommands: ["switch"], headerTime: true, carryPending: true, tail: 6, resetTokens: 120000, gapRefreshMinutes: 60, gapCheckpoint: false, gapMinTokens: 0, keepWarmMinutes: 0, night: "stale", eagerReset: false, topicMode: "switch" },
  C2: { id: "C2", label: "C2 · a desk (context) per topic, server routes", layout: "lazy", extraCommands: ["focus"], headerTime: true, carryPending: true, tail: 6, resetTokens: 120000, gapRefreshMinutes: 60, gapCheckpoint: false, gapMinTokens: 0, keepWarmMinutes: 0, night: "stale", eagerReset: false, topicMode: "desks" },
  D: { id: "D", label: "D · lazy memory, drop only when cold and large, topic-tagged chat", layout: "lazy", extraCommands: ["recall"], headerTime: true, carryPending: true, tail: 6, resetTokens: 180000, gapRefreshMinutes: 50, gapCheckpoint: true, gapMinTokens: 100000, keepWarmMinutes: 0, night: "checkpoint", eagerReset: false, topicMode: "tags" },
  F: { id: "F", label: "F · recommended: D plus keep-alive, crew close, server-side sub-agent cap", layout: "lazy", extraCommands: ["recall", "close"], headerTime: true, carryPending: true, tail: 6, resetTokens: 180000, gapRefreshMinutes: 50, gapCheckpoint: true, gapMinTokens: 100000, keepWarmMinutes: 180, night: "checkpoint", eagerReset: false, topicMode: "tags" },
};

function sections(md: string): { head: string; parts: { title: string; body: string }[] } {
  const chunks = md.split(/\n(?=## )/);
  const head = chunks.shift() ?? "";
  return { head, parts: chunks.map((c) => ({ title: c.slice(3, c.indexOf("\n")).trim(), body: c })) };
}

function fragment(name: string): string {
  return readFileSync(join(labDir, "rules", name), "utf8").trim();
}

const DROP_WHEN: Record<DesignId, string> = {
  A: "",
  B: "every night, after every pause longer than an hour, and when you ask for it",
  C1: "every night, after every pause longer than an hour, and every time the topic changes",
  C2: "every night, and a desk that has been quiet for long",
  D: "when the conversation has paused for about an hour and the context has grown large, or when it grows very large",
  F: "when the conversation has paused for hours and the context has grown large, or when it grows very large",
};

const EXTRA_COMMAND_LINES: Record<string, string> = {
  switch: "crew switch <slug>|new|general         restart your context on another topic and get his message again",
  focus: "crew focus <slug>|front               give his message to another desk",
  recall: "crew recall <slug> [--messages N]      the last chat messages filed under a topic, word for word",
  close: "crew close <questionId> --answer <text>  close a card he answered in conversation",
};

export function renderRules(policy: Policy, vars: { memoryDir: string; crew: string }): string {
  const shared = readFileSync(join(repoDir, "agents", "SHARED.md"), "utf8");
  let text: string;
  if (policy.id === "A") {
    text = shared.trim();
  } else if (policy.id === "F") {
    text = readFileSync(join(labDir, "proposed", "SHARED.md"), "utf8").trim();
  } else {
    const { head, parts } = sections(shared);
    const out: string[] = [head.trim()];
    for (const part of parts) {
      if (part.title === "Memory") {
        out.push(fragment("memory-lazy.md").replace("{{dropWhen}}", DROP_WHEN[policy.id]));
        if (policy.topicMode === "switch") out.push(fragment("topic-switch.md"));
        if (policy.topicMode === "desks") out.push(fragment("desks.md"));
        if (policy.topicMode === "tags") out.push(fragment("topics-tags.md"));
        continue;
      }
      if (part.title.startsWith("The `crew` command")) {
        const lines = policy.extraCommands.map((c) => EXTRA_COMMAND_LINES[c]).join("\n");
        let body = part.body.trim();
        if (lines) body = body.replace(/\n```\s*$/, `\n${lines}\n\`\`\``);
        if (policy.topicMode === "desks") body = body.replace("crew sub start --title <t>", "crew sub start --title <t> --task <slug>");
        out.push(body);
        continue;
      }
      out.push(part.body.trim());
    }
    text = out.join("\n\n");
  }
  text = `${text}\n\n${fragment("identity.md")}`;
  return text
    .replaceAll("{{name}}", "Trailbook")
    .replaceAll("{{id}}", "trailbook")
    .replaceAll("{{projectRoot}}", "/home/orchestrator/projects/trailbook")
    .replaceAll("{{memoryDir}}", vars.memoryDir)
    .replaceAll("{{crew}}", vars.crew)
    .replaceAll("{{owner}}", "Andrei")
    .replace(/\{\{t3:(\w+)\}\}/g, "t3_$1");
}
