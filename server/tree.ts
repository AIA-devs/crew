import { errorText } from "./errors.ts";
import type { Store, SubRow } from "./store.ts";
import type { AgentStatus, AgentView } from "./supervisor.ts";
import type { T3, T3BackgroundTask, T3Helper, T3Sender } from "./t3/types.ts";
import { isTerminal } from "./t3/types.ts";

export type TreeKind = "bird" | "sub" | "bg" | "linked" | "delegate" | "helper" | "task" | "outside";
export type TreeStatus = "running" | "waiting" | "queued" | "idle" | "done" | "failed" | "stopped";
export type TreeNode = {
  id: string;
  parent: string | null;
  agentId: string;
  kind: TreeKind;
  title: string;
  status: TreeStatus;
  background: boolean;
  activity: string | null;
  link: string | null;
  startedAt: string | null;
  endedAt: string | null;
  more?: number;
};
export type TreeLink = { from: string; to: string; kind: "peer" | "thread"; count: number; lastAt: string };
export type CrewTree = { at: string; nodes: TreeNode[]; links: TreeLink[] };

export const TREE_POLL_MS = 3000;
export const RECENT_MS = 2 * 60 * 60 * 1000;
export const LINK_MS = 24 * 60 * 60 * 1000;
export const MAX_FINISHED = 6;
export const MAX_DEPTH = 6;
export const MAX_NODES = 400;
export const MAX_OUTSIDE = 12;
export const TITLE_MAX = 120;
export const ACTIVITY_MAX = 160;

export type TreeBird = { agentId: string; name: string; status: AgentStatus; link: string | null; threadId: string | null; startedAt: string | null; projectRoot: string | null };
export type TreePeer = { from: string; to: string; count: number; lastAt: string };
export type TreeThread = { title: string; link: string; deleted: boolean; parentThreadId: string | null; createdAt: string | null };

export type TreeT3 = {
  helpers(threadId: string): T3Helper[];
  tasks(threadId: string): T3BackgroundTask[];
  senders(threadId: string, since: string): T3Sender[];
  thread(threadId: string): TreeThread | null;
  projectRoot(threadId: string): string | null;
  activeRun(threadId: string): string | null;
  activity(runId: string): string | null;
  waiting(threadId: string): boolean;
  link(threadId: string): string;
};

export type TreeInput = {
  now: Date;
  birds: TreeBird[];
  subs: SubRow[];
  waitingSubs: ReadonlySet<string>;
  owners: ReadonlyMap<string, string>;
  peers: TreePeer[];
  t3: TreeT3 | null;
};

type Child = { node: TreeNode; threadId: string | null };

const UNDATED = "\uffff";
type Expand = { node: TreeNode; threadId: string | null; depth: number };

const FINISHED: ReadonlySet<TreeStatus> = new Set(["done", "failed", "stopped"]);
const BIRD_STATUS: Record<AgentStatus, TreeStatus> = { working: "running", "waiting-for-you": "waiting", refreshing: "queued", error: "failed", idle: "idle" };
const HELPER_STATUS: Record<string, TreeStatus> = { pending: "running", running: "running", waiting: "waiting", completed: "done", failed: "failed", cancelled: "stopped", interrupted: "stopped", stopped: "stopped" };

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function firstLine(text: string | null | undefined): string {
  return (text ?? "").split("\n").map((line) => line.trim()).find(Boolean) ?? "";
}

export function plainLine(text: string | null | undefined): string {
  return firstLine(text)
    .replace(/^#{1,6}\s+/, "")
    .replace(/`+/g, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w])_(?!\s)([^_]+?)_(?!\w)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

function optional(text: string, max: number): string | null {
  return text ? clip(text, max) : null;
}

function finished(node: TreeNode): boolean {
  return FINISHED.has(node.status);
}

function byStart(a: Child, b: Child): number {
  const left = a.node.startedAt ?? UNDATED;
  const right = b.node.startedAt ?? UNDATED;
  if (left !== right) return left < right ? -1 : 1;
  return a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0;
}

function byEndDesc(a: Child, b: Child): number {
  const left = a.node.endedAt ?? "";
  const right = b.node.endedAt ?? "";
  if (left !== right) return left < right ? 1 : -1;
  return a.node.id < b.node.id ? -1 : 1;
}

export function subStatus(sub: SubRow, waiting: boolean): TreeStatus {
  if (sub.state === "queued") return "queued";
  if (sub.state === "done") return "done";
  if (sub.state === "stopped") return "stopped";
  if (waiting) return "waiting";
  if (sub.last_run_status === null || !isTerminal(sub.last_run_status)) return "running";
  return sub.last_run_status === "failed" ? "failed" : "idle";
}

function subKind(sub: SubRow): TreeKind {
  if (Number(sub.bg) === 1) return "bg";
  return Number(sub.linked) === 1 ? "linked" : "sub";
}

class Builder {
  private readonly nodes: TreeNode[] = [];
  private readonly links = new Map<string, TreeLink>();
  private readonly input: TreeInput;
  private readonly ids = new Set<string>();
  private readonly threadNodes = new Map<string, TreeNode>();
  private readonly active = new Map<string, string | null>();
  private readonly recentSince: string;
  private readonly linkSince: string;
  private outside = 0;

  constructor(input: TreeInput) {
    this.input = input;
    this.recentSince = new Date(input.now.getTime() - RECENT_MS).toISOString();
    this.linkSince = new Date(input.now.getTime() - LINK_MS).toISOString();
  }

  build(): CrewTree {
    const queue: Expand[] = [];
    for (const bird of this.input.birds) {
      const node = this.birdNode(bird);
      this.add(node, bird.threadId);
      queue.push({ node, threadId: bird.threadId, depth: 1 });
    }
    for (let at = 0; at < queue.length; at += 1) {
      const entry = queue[at]!;
      for (const child of this.place(entry.node, this.children(entry))) {
        const depth = child.node.kind === "helper" || child.node.kind === "delegate" ? entry.depth + 1 : 1;
        if (child.threadId && depth <= MAX_DEPTH) queue.push({ node: child.node, threadId: child.threadId, depth });
      }
    }
    this.peerLinks();
    this.threadLinks();
    return { at: this.input.now.toISOString(), nodes: this.nodes, links: this.sortedLinks() };
  }

  private full(): boolean {
    return this.nodes.length >= MAX_NODES;
  }

  private add(node: TreeNode, threadId: string | null): boolean {
    if (this.full() || this.ids.has(node.id)) return false;
    this.ids.add(node.id);
    this.nodes.push(node);
    if (threadId) this.threadNodes.set(threadId, node);
    return true;
  }

  private place(parent: TreeNode, candidates: Child[]): Child[] {
    const shown = candidates.filter((child) => !finished(child.node) || (child.node.endedAt !== null && child.node.endedAt >= this.recentSince));
    const dropped = new Set(shown.filter((child) => finished(child.node)).sort(byEndDesc).slice(MAX_FINISHED).map((child) => child.node.id));
    if (dropped.size > 0) parent.more = dropped.size;
    const placed: Child[] = [];
    for (const child of shown.filter((c) => !dropped.has(c.node.id)).sort(byStart)) {
      if (this.full()) break;
      if (this.add(child.node, child.threadId)) placed.push(child);
    }
    return placed;
  }

  private children(entry: Expand): Child[] {
    const children = entry.node.kind === "bird" ? this.subChildren(entry.node) : [];
    const t3 = this.input.t3;
    if (!t3 || !entry.threadId) return children;
    for (const helper of t3.helpers(entry.threadId)) if (this.recentHelper(helper)) children.push(this.helperChild(entry.node, entry.threadId, helper));
    if (!finished(entry.node)) for (const task of t3.tasks(entry.threadId)) children.push(this.taskChild(entry.node, entry.threadId, task));
    return children;
  }

  private recentHelper(helper: T3Helper): boolean {
    if (!FINISHED.has(HELPER_STATUS[helper.status] ?? "idle")) return true;
    return helper.completedAt !== null && helper.completedAt >= this.recentSince;
  }

  private activeRun(threadId: string): string | null {
    if (!this.active.has(threadId)) this.active.set(threadId, this.input.t3?.activeRun(threadId) ?? null);
    return this.active.get(threadId) ?? null;
  }

  private birdNode(bird: TreeBird): TreeNode {
    const runId = this.input.t3 && bird.threadId ? this.activeRun(bird.threadId) : null;
    const activity = runId ? firstLine(this.input.t3!.activity(runId)) : "";
    return {
      id: `agent:${bird.agentId}`,
      parent: null,
      agentId: bird.agentId,
      kind: "bird",
      title: clip(bird.name, TITLE_MAX),
      status: BIRD_STATUS[bird.status] ?? "idle",
      background: false,
      activity: optional(activity, ACTIVITY_MAX),
      link: bird.link,
      startedAt: bird.startedAt,
      endedAt: null,
    };
  }

  private subChildren(bird: TreeNode): Child[] {
    return this.input.subs
      .filter((sub) => sub.agent_id === bird.agentId && (sub.state === "active" || sub.state === "queued" || sub.updated_at >= this.recentSince))
      .map((sub) => this.subChild(bird, sub));
  }

  private subChild(bird: TreeNode, sub: SubRow): Child {
    const status = subStatus(sub, this.input.waitingSubs.has(sub.thread_id));
    const kind = subKind(sub);
    const isThread = sub.state !== "queued" && Boolean(sub.link);
    return {
      node: {
        id: sub.thread_id,
        parent: bird.id,
        agentId: bird.agentId,
        kind,
        title: clip(sub.title, TITLE_MAX),
        status,
        background: kind === "bg" && status === "running",
        activity: optional(firstLine(sub.activity_text), ACTIVITY_MAX),
        link: sub.link || null,
        startedAt: sub.created_at,
        endedAt: FINISHED.has(status) ? sub.updated_at : null,
      },
      threadId: isThread ? sub.thread_id : null,
    };
  }

  private helperChild(parent: TreeNode, parentThreadId: string, helper: T3Helper): Child {
    const t3 = this.input.t3!;
    const child = helper.childThreadId ? t3.thread(helper.childThreadId) : null;
    const childThreadId = child && !child.deleted ? helper.childThreadId : null;
    let status = HELPER_STATUS[helper.status] ?? "idle";
    if (childThreadId && !FINISHED.has(status) && t3.waiting(childThreadId)) status = "waiting";
    const open = status === "running" || status === "waiting";
    const kind: TreeKind = helper.origin === "app_owned" ? "delegate" : "helper";
    const activity = open ? firstLine(helper.progress) : FINISHED.has(status) ? plainLine(helper.result) : "";
    return {
      node: {
        id: helper.childThreadId ?? helper.id,
        parent: parent.id,
        agentId: parent.agentId,
        kind,
        title: clip(helper.title, TITLE_MAX) || (kind === "delegate" ? "Delegated task" : "Sub-agent"),
        status,
        background: open && this.activeRun(parentThreadId) === null,
        activity: optional(activity, ACTIVITY_MAX),
        link: childThreadId ? t3.link(childThreadId) : parent.link,
        startedAt: helper.startedAt,
        endedAt: helper.completedAt,
      },
      threadId: childThreadId,
    };
  }

  private taskChild(parent: TreeNode, threadId: string, task: T3BackgroundTask): Child {
    const description = firstLine(task.description);
    const command = firstLine(task.command);
    const title = clip(description || command || task.kind, TITLE_MAX);
    return {
      node: {
        id: `task:${threadId}:${task.taskId}`,
        parent: parent.id,
        agentId: parent.agentId,
        kind: "task",
        title,
        status: "running",
        background: true,
        activity: description && command && !command.startsWith(description) ? clip(command, ACTIVITY_MAX) : null,
        link: this.input.t3!.link(threadId),
        startedAt: null,
        endedAt: null,
      },
      threadId: null,
    };
  }

  private link(from: string, to: string, kind: TreeLink["kind"], count: number, lastAt: string): void {
    const key = `${kind}\u0000${from}\u0000${to}`;
    const found = this.links.get(key);
    if (!found) {
      this.links.set(key, { from, to, kind, count, lastAt });
      return;
    }
    found.count += count;
    if (lastAt > found.lastAt) found.lastAt = lastAt;
  }

  private peerLinks(): void {
    for (const peer of this.input.peers) {
      const from = `agent:${peer.from}`;
      const to = `agent:${peer.to}`;
      if (peer.from === peer.to || !this.ids.has(from) || !this.ids.has(to) || peer.lastAt < this.linkSince) continue;
      this.link(from, to, "peer", peer.count, peer.lastAt);
    }
  }

  private threadLinks(): void {
    const t3 = this.input.t3;
    if (!t3) return;
    for (const [threadId, receiver] of [...this.threadNodes]) {
      for (const sender of t3.senders(threadId, this.linkSince)) {
        const from = this.senderNode(sender.senderThreadId, receiver);
        if (!from || from === receiver.id || from === receiver.parent) continue;
        this.link(from, receiver.id, "thread", sender.count, sender.lastAt);
      }
    }
  }

  private senderNode(threadId: string, receiver: TreeNode): string | null {
    const owner = this.input.owners.get(threadId);
    if (owner && this.ids.has(`agent:${owner}`)) return `agent:${owner}`;
    const shown = this.threadNodes.get(threadId);
    if (shown) return shown.id;
    return this.outsideNode(threadId, receiver)?.id ?? null;
  }

  private outsideNode(threadId: string, receiver: TreeNode): TreeNode | null {
    if (this.outside >= MAX_OUTSIDE || this.full()) return null;
    const t3 = this.input.t3!;
    const thread = t3.thread(threadId);
    if (!thread || thread.deleted || thread.parentThreadId) return null;
    const root = t3.projectRoot(threadId);
    const bird = this.input.birds.find((b) => root !== null && b.projectRoot === root)?.agentId ?? receiver.agentId;
    const node: TreeNode = {
      id: threadId,
      parent: `agent:${bird}`,
      agentId: bird,
      kind: "outside",
      title: clip(thread.title, TITLE_MAX) || "T3 thread",
      status: this.activeRun(threadId) ? "running" : "idle",
      background: false,
      activity: null,
      link: thread.link,
      startedAt: thread.createdAt,
      endedAt: null,
    };
    if (!this.add(node, threadId)) return null;
    this.outside += 1;
    return node;
  }

  private sortedLinks(): TreeLink[] {
    const order = (link: TreeLink) => `${link.kind === "peer" ? 0 : 1}\u0000${link.from}\u0000${link.to}`;
    return [...this.links.values()].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  }
}

export function buildTree(input: TreeInput): CrewTree {
  return new Builder(input).build();
}

export function treeKey(tree: CrewTree): string {
  return JSON.stringify({ nodes: tree.nodes, links: tree.links });
}

export type TreeSourceDeps = {
  t3: T3;
  store: Pick<Store, "agent" | "recentSubs" | "threadOwners" | "agentThreadStartedAt" | "peerPairsSince">;
  views(): Pick<AgentView, "id" | "name" | "status" | "link">[];
  projectRoot(agentId: string): string | null;
  subWaiting?(threadId: string): boolean;
  clock(): Date;
  log(kind: string, agentId: string | null, detail: unknown): void;
};

const LOGGED_MAX = 100;

export class TreeSource {
  private readonly deps: TreeSourceDeps;
  private readonly logged = new Set<string>();

  constructor(deps: TreeSourceDeps) {
    this.deps = deps;
  }

  build(): CrewTree {
    const crew = this.crewInput();
    try {
      return buildTree({ ...crew, t3: this.t3View() });
    } catch (error) {
      this.failed(error);
      return buildTree({ ...crew, t3: null });
    }
  }

  private failed(error: unknown): void {
    const message = errorText(error);
    if (this.logged.has(message)) return;
    if (this.logged.size >= LOGGED_MAX) this.logged.clear();
    this.logged.add(message);
    this.deps.log("tree-error", null, { error: message });
  }

  private crewInput(): Omit<TreeInput, "t3"> {
    const { store } = this.deps;
    const now = this.deps.clock();
    const views = this.deps.views();
    const ids = views.map((view) => view.id);
    const birds = views.map((view) => {
      const threadId = store.agent(view.id)?.current_thread_id ?? null;
      return { agentId: view.id, name: view.name, status: view.status, link: view.link, threadId, startedAt: threadId ? store.agentThreadStartedAt(threadId) : null, projectRoot: this.deps.projectRoot(view.id) };
    });
    const agentIds = new Set(ids);
    const subs = store.recentSubs(new Date(now.getTime() - RECENT_MS).toISOString()).filter((sub) => agentIds.has(sub.agent_id));
    const waitingSubs = new Set(subs.filter((sub) => sub.state === "active" && this.deps.subWaiting?.(sub.thread_id)).map((sub) => sub.thread_id));
    return { now, birds, subs, waitingSubs, owners: store.threadOwners(), peers: store.peerPairsSince(ids, new Date(now.getTime() - LINK_MS).toISOString()) };
  }

  private t3View(): TreeT3 | null {
    const t3 = this.deps.t3;
    const helpers = t3.helpers?.bind(t3);
    const tasks = t3.backgroundTaskList?.bind(t3);
    const senders = t3.threadSenders?.bind(t3);
    if (!helpers || !tasks || !senders) return null;
    let waiting: Set<string> | null = null;
    return {
      helpers,
      tasks,
      senders,
      thread: (threadId) => {
        const thread = t3.thread(threadId);
        return thread ? { title: thread.title, link: thread.link, deleted: thread.deletedAt !== null, parentThreadId: thread.parentThreadId ?? null, createdAt: thread.createdAt || null } : null;
      },
      projectRoot: (threadId) => t3.projectRootForThread?.(threadId) ?? null,
      activeRun: (threadId) => {
        const run = t3.latestRun(threadId);
        return run && !isTerminal(run.status) ? run.runId : null;
      },
      activity: (runId) => t3.runActivity(runId)?.text ?? null,
      waiting: (threadId) => {
        waiting ??= new Set(t3.waitingPrompts().map((prompt) => prompt.threadId));
        return waiting.has(threadId);
      },
      link: (threadId) => t3.link(threadId),
    };
  }
}
