import type { T3TurnItem } from "./t3/types.ts";

export type ActivityKind = "thinking" | "agents" | "web" | "memory" | "tools";

export type AgentActivity = { kind: ActivityKind; at: string };

const WEB_TOOLS: ReadonlySet<string> = new Set(["WebSearch", "WebFetch"]);
const AGENT_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task", "SendMessage"]);
const WORK_TYPES: ReadonlySet<string> = new Set(["command_execution", "dynamic_tool", "file_change", "file_search", "web_search", "subagent"]);
const CREW_AGENTS = /(^|[\s;&|(`])crew\s+(sub|bg|tell|reply)\b/;
const CREW_MEMORY = /(^|[\s;&|(`])crew\s+(recall|status|agenda|todo|later|watch)\b/;

function underAny(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => root !== "" && (path === root || path.startsWith(`${root}/`)));
}

function mentionsAny(text: string, roots: readonly string[]): boolean {
  return roots.some((root) => root !== "" && text.includes(root));
}

export function classifyActivity(item: T3TurnItem | null, memoryPaths: readonly string[]): ActivityKind {
  if (!item) return "thinking";
  const tool = item.toolName ?? "";
  const command = item.command ?? "";
  if (item.type === "web_search" || WEB_TOOLS.has(tool)) return "web";
  if (item.type === "subagent" || AGENT_TOOLS.has(tool) || tool.startsWith("mcp__t3-code__t3_thread_") || tool === "delegate_task" || tool.endsWith("__delegate_task") || CREW_AGENTS.test(command)) return "agents";
  if (CREW_MEMORY.test(command) || mentionsAny(command, memoryPaths) || (item.path !== null && underAny(item.path, memoryPaths))) return "memory";
  if (WORK_TYPES.has(item.type) || tool !== "") return "tools";
  return "thinking";
}
