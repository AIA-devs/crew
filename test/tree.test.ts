import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import type { SubRow } from "../server/store.ts";
import type { T3BackgroundTask, T3Helper, T3Sender } from "../server/t3/types.ts";
import { buildTree, type CrewTree, MAX_NODES, MAX_OUTSIDE, plainLine, type TreeBird, type TreeInput, type TreeNode, type TreeT3, type TreeThread } from "../server/tree.ts";
import { boot, makeApp, type TestApp } from "./helpers.ts";

const NOW = new Date("2026-12-11T12:00:00.000Z");

function ago(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

function bird(agentId: string, extra: Partial<TreeBird> = {}): TreeBird {
  return { agentId, name: agentId.toUpperCase(), status: "idle", link: `link:${agentId}`, threadId: `thread-${agentId}`, startedAt: ago(300), projectRoot: `/projects/${agentId}`, ...extra };
}

function sub(agentId: string, threadId: string, extra: Partial<SubRow> = {}): SubRow {
  return {
    thread_id: threadId,
    agent_id: agentId,
    title: `Sub ${threadId}`,
    project_root: `/projects/${agentId}`,
    branch: null,
    link: `link:${threadId}`,
    model: null,
    state: "active",
    created_at: ago(100),
    updated_at: ago(10),
    last_run_id: null,
    last_run_status: "running",
    last_handled_run_id: null,
    activity_text: null,
    activity_at: null,
    watchdog_json: null,
    task: null,
    alias: null,
    bg: 0,
    linked: 0,
    base: null,
    worktree_removed_at: null,
    provider: null,
    pinned: 0,
    by_choice: 0,
    parked_json: null,
    ...extra,
  };
}

let itemCount = 0;

function helper(threadId: string, extra: Partial<T3Helper> = {}): T3Helper {
  itemCount += 1;
  return { id: `item-${itemCount}`, threadId, runId: null, childThreadId: null, title: `Helper ${itemCount}`, origin: "provider_native", status: "running", progress: null, result: null, startedAt: ago(50), completedAt: null, ...extra };
}

class View implements TreeT3 {
  readonly helperMap = new Map<string, T3Helper[]>();
  readonly taskMap = new Map<string, T3BackgroundTask[]>();
  readonly senderMap = new Map<string, T3Sender[]>();
  readonly threads = new Map<string, TreeThread>();
  readonly roots = new Map<string, string>();
  readonly runs = new Map<string, string>();
  readonly activities = new Map<string, string>();
  readonly waitingThreads = new Set<string>();
  readonly sinceSeen: string[] = [];

  helpers(threadId: string): T3Helper[] {
    return this.helperMap.get(threadId) ?? [];
  }

  tasks(threadId: string): T3BackgroundTask[] {
    return this.taskMap.get(threadId) ?? [];
  }

  senders(threadId: string, since: string): T3Sender[] {
    this.sinceSeen.push(since);
    return this.senderMap.get(threadId) ?? [];
  }

  thread(threadId: string): TreeThread | null {
    return this.threads.get(threadId) ?? null;
  }

  projectRoot(threadId: string): string | null {
    return this.roots.get(threadId) ?? null;
  }

  activeRun(threadId: string): string | null {
    return this.runs.get(threadId) ?? null;
  }

  activity(runId: string): string | null {
    return this.activities.get(runId) ?? null;
  }

  waiting(threadId: string): boolean {
    return this.waitingThreads.has(threadId);
  }

  link(threadId: string): string {
    return `link:${threadId}`;
  }

  addThread(threadId: string, extra: Partial<TreeThread> = {}): string {
    this.threads.set(threadId, { title: `Thread ${threadId}`, link: `link:${threadId}`, deleted: false, parentThreadId: null, createdAt: ago(500), ...extra });
    return threadId;
  }

  addHelper(threadId: string, extra: Partial<T3Helper> = {}): T3Helper {
    const item = helper(threadId, extra);
    this.helperMap.set(threadId, [...this.helpers(threadId), item]);
    if (item.childThreadId) this.addThread(item.childThreadId, { parentThreadId: threadId });
    return item;
  }
}

function input(extra: Partial<TreeInput> = {}): TreeInput {
  return { now: NOW, birds: [bird("alpha")], subs: [], waitingSubs: new Set(), owners: new Map(), peers: [], t3: null, ...extra };
}

function node(tree: CrewTree, id: string): TreeNode {
  const found = tree.nodes.find((n) => n.id === id);
  assert.ok(found, `no node ${id}`);
  return found;
}

function childIds(tree: CrewTree, parent: string): string[] {
  return tree.nodes.filter((n) => n.parent === parent).map((n) => n.id);
}

describe("Flock tree builder", () => {
  test("birds come in the order of the list with their status, name, link, start and the activity of a running turn", () => {
    const view = new View();
    view.runs.set("thread-alpha", "run-a");
    view.activities.set("run-a", `\n  Reading the logs\nsecond line`);
    view.runs.set("thread-gamma", "run-g");
    view.activities.set("run-g", "x".repeat(300));
    const tree = buildTree(
      input({
        birds: [
          bird("alpha", { status: "working", name: "Станислав" }),
          bird("beta", { status: "waiting-for-you" }),
          bird("gamma", { status: "refreshing" }),
          bird("delta", { status: "error", threadId: null, link: null, startedAt: null }),
          bird("eps", { status: "idle" }),
        ],
        t3: view,
      }),
    );
    assert.deepEqual(tree.nodes.map((n) => [n.id, n.kind, n.status, n.parent]), [
      ["agent:alpha", "bird", "running", null],
      ["agent:beta", "bird", "waiting", null],
      ["agent:gamma", "bird", "queued", null],
      ["agent:delta", "bird", "failed", null],
      ["agent:eps", "bird", "idle", null],
    ]);
    assert.deepEqual(node(tree, "agent:alpha"), { id: "agent:alpha", parent: null, agentId: "alpha", kind: "bird", title: "Станислав", status: "running", background: false, activity: "Reading the logs", link: "link:alpha", startedAt: ago(300), endedAt: null });
    assert.equal(node(tree, "agent:gamma").activity, `${"x".repeat(159)}…`);
    assert.equal(node(tree, "agent:beta").activity, null);
    assert.equal(node(tree, "agent:delta").link, null);
    assert.equal(tree.at, NOW.toISOString());
    assert.deepEqual(tree.links, []);
  });

  test("Crew sub-agents: kinds, statuses, background jobs, activity, placeholders without a link, finished ones only within 2 hours", () => {
    const subs = [
      sub("alpha", "running", { last_run_status: "running", activity_text: "**Fixing** the build\nmore" }),
      sub("alpha", "fresh", { last_run_status: null }),
      sub("alpha", "idle", { last_run_status: "completed" }),
      sub("alpha", "failed", { last_run_status: "failed", updated_at: ago(20) }),
      sub("alpha", "asks", { last_run_status: "running" }),
      sub("alpha", "pending-ab12", { state: "queued", link: "", last_run_status: null }),
      sub("alpha", "job", { bg: 1, last_run_status: "running" }),
      sub("alpha", "job-idle", { bg: 1, last_run_status: "completed" }),
      sub("alpha", "lead", { linked: 1, last_run_status: "interrupted" }),
      sub("alpha", "done", { state: "done", last_run_status: "completed", updated_at: ago(30) }),
      sub("alpha", "stopped-old", { state: "stopped", updated_at: ago(180) }),
      sub("beta", "elsewhere"),
    ];
    const tree = buildTree(input({ subs, waitingSubs: new Set(["asks"]) }));
    const by = (id: string) => node(tree, id);
    assert.deepEqual(
      childIds(tree, "agent:alpha").map((id) => [id, by(id).kind, by(id).status, by(id).background]),
      [
        ["asks", "sub", "waiting", false],
        ["done", "sub", "done", false],
        ["failed", "sub", "failed", false],
        ["fresh", "sub", "running", false],
        ["idle", "sub", "idle", false],
        ["job", "bg", "running", true],
        ["job-idle", "bg", "idle", false],
        ["lead", "linked", "idle", false],
        ["pending-ab12", "sub", "queued", false],
        ["running", "sub", "running", false],
      ],
    );
    assert.equal(by("running").activity, "**Fixing** the build");
    assert.equal(by("running").link, "link:running");
    assert.equal(by("running").startedAt, ago(100));
    assert.equal(by("running").endedAt, null);
    assert.equal(by("done").endedAt, ago(30));
    assert.equal(by("failed").endedAt, ago(20));
    assert.equal(by("pending-ab12").link, null);
    assert.equal(tree.nodes.some((n) => n.id === "stopped-old" || n.id === "elsewhere"), false);
  });

  test("T3 children: sub-agents and delegated tasks with their statuses, nested inside delegated threads, background once the parent's turn ended", () => {
    const view = new View();
    view.runs.set("delegate-thread", "run-d");
    const running = view.addHelper("thread-alpha", { title: "Check docs", childThreadId: "thread:subagent:1", progress: "Running Read docs\nmore", startedAt: ago(40) });
    const done = view.addHelper("thread-alpha", { title: "## Review", childThreadId: "thread:subagent:2", status: "completed", result: "## **Done**: `npm test` passes and *all* is_fine_here\n\nDetails", startedAt: ago(45), completedAt: ago(5) });
    const delegate = view.addHelper("thread-alpha", { title: "Delegated review", origin: "app_owned", childThreadId: "delegate-thread", startedAt: ago(42) });
    const nested = view.addHelper("delegate-thread", { title: "Nested helper", childThreadId: "thread:subagent:3", startedAt: ago(30) });
    const missing = { ...helper("thread-alpha", { title: "Child thread gone", childThreadId: "thread:subagent:gone", status: "pending", startedAt: ago(38) }) };
    view.helperMap.get("thread-alpha")!.push(missing);
    const noChild = view.addHelper("thread-alpha", { title: "No child id", status: "waiting", startedAt: ago(37) });
    const asks = view.addHelper("thread-alpha", { title: "Asks in T3", childThreadId: "thread:subagent:asks", startedAt: ago(36) });
    view.waitingThreads.add("thread:subagent:asks");
    const cancelled = view.addHelper("thread-alpha", { status: "cancelled", startedAt: ago(35), completedAt: ago(4) });
    const interrupted = view.addHelper("thread-alpha", { status: "interrupted", startedAt: ago(34), completedAt: ago(3) });
    const rolled = view.addHelper("thread-alpha", { status: "stopped", startedAt: ago(33), completedAt: ago(2) });
    const failed = view.addHelper("thread-alpha", { status: "failed", startedAt: ago(32), completedAt: ago(1), result: null });
    const odd = view.addHelper("thread-alpha", { status: "something-new", startedAt: ago(31) });
    const tree = buildTree(input({ t3: view }));
    const by = (id: string) => node(tree, id);
    assert.deepEqual(childIds(tree, "agent:alpha"), [done.childThreadId, delegate.childThreadId, running.childThreadId, missing.childThreadId, noChild.id, asks.childThreadId, cancelled.id, interrupted.id, rolled.id, failed.id, odd.id]);
    assert.deepEqual(by(running.childThreadId!), { id: "thread:subagent:1", parent: "agent:alpha", agentId: "alpha", kind: "helper", title: "Check docs", status: "running", background: true, activity: "Running Read docs", link: "link:thread:subagent:1", startedAt: ago(40), endedAt: null });
    assert.equal(by(done.childThreadId!).status, "done");
    assert.equal(by(done.childThreadId!).title, "## Review");
    assert.equal(by(done.childThreadId!).activity, "Done: npm test passes and all is_fine_here");
    assert.equal(by(done.childThreadId!).background, false);
    assert.equal(by(done.childThreadId!).endedAt, ago(5));
    assert.equal(by("delegate-thread").kind, "delegate");
    assert.equal(by("delegate-thread").activity, null);
    assert.deepEqual(childIds(tree, "delegate-thread"), [nested.childThreadId]);
    assert.equal(by(nested.childThreadId!).background, false, "the delegated thread's own turn still runs");
    assert.equal(by(nested.childThreadId!).agentId, "alpha");
    assert.equal(by(missing.childThreadId!).status, "running");
    assert.equal(by(missing.childThreadId!).link, "link:alpha");
    assert.equal(by(noChild.id).status, "waiting");
    assert.equal(by(noChild.id).link, "link:alpha");
    assert.equal(by(asks.childThreadId!).status, "waiting");
    assert.deepEqual([cancelled, interrupted, rolled, failed, odd].map((item) => by(item.id).status), ["stopped", "stopped", "stopped", "failed", "idle"]);
    assert.equal(by(failed.id).activity, null);
    assert.equal(by(odd.id).background, false);
    view.runs.set("thread-alpha", "run-a");
    assert.equal(node(buildTree(input({ t3: view })), running.childThreadId!).background, false, "while the parent's turn runs, its sub-agents are not background work");
  });

  test("sub-agent threads and their helpers; nesting stops after 6 levels", () => {
    const view = new View();
    view.addHelper("running", { title: "Inside a Crew sub-agent", childThreadId: "inside" });
    let parent = "thread-alpha";
    for (let level = 1; level <= 8; level += 1) {
      view.addHelper(parent, { origin: "app_owned", childThreadId: `level-${level}` });
      parent = `level-${level}`;
    }
    const tree = buildTree(input({ subs: [sub("alpha", "running"), sub("alpha", "pending-x", { state: "queued", link: "" })], t3: view }));
    assert.deepEqual(childIds(tree, "running"), ["inside"]);
    assert.ok(tree.nodes.some((n) => n.id === "level-6"));
    assert.equal(tree.nodes.some((n) => n.id === "level-7"), false);
  });

  test("background shells and Monitors: title, command as activity, id, link; none under a finished node", () => {
    const view = new View();
    view.taskMap.set("thread-alpha", [
      { taskId: "b1", kind: "command", command: "npm test\n--watch", description: "Run the tests" },
      { taskId: "b2", kind: "monitor", command: "tail -f build.log", description: null },
      { taskId: "b3", kind: "command", command: "make all && make check", description: "make all" },
    ]);
    view.taskMap.set("done", [{ taskId: "b4", kind: "command", command: "sleep 100", description: null }]);
    view.taskMap.set("idle", [{ taskId: "b5", kind: "command", command: "sleep 100", description: null }]);
    const tree = buildTree(input({ subs: [sub("alpha", "done", { state: "done", updated_at: ago(5) }), sub("alpha", "idle", { last_run_status: "completed" })], t3: view }));
    assert.deepEqual(node(tree, "task:thread-alpha:b1"), { id: "task:thread-alpha:b1", parent: "agent:alpha", agentId: "alpha", kind: "task", title: "Run the tests", status: "running", background: true, activity: "npm test", link: "link:thread-alpha", startedAt: null, endedAt: null });
    assert.equal(node(tree, "task:thread-alpha:b2").title, "tail -f build.log");
    assert.equal(node(tree, "task:thread-alpha:b2").activity, null);
    assert.equal(node(tree, "task:thread-alpha:b3").activity, null, "a description that only repeats the command adds nothing");
    assert.deepEqual(childIds(tree, "idle"), ["task:idle:b5"]);
    assert.deepEqual(childIds(tree, "done"), []);
  });

  test("finished children show only within 2 hours, at most 6 per parent, the newest by end, the rest counted in more; open ones always; order by start then id", () => {
    const subs = [
      ...Array.from({ length: 9 }, (_, i) => sub("alpha", `done-${i}`, { state: "done", created_at: ago(200 - i), updated_at: ago(10 + i * 10) })),
      sub("alpha", "done-old", { state: "done", updated_at: ago(130) }),
      sub("alpha", "open-b", { created_at: ago(500) }),
      sub("alpha", "open-a", { created_at: ago(500) }),
      sub("alpha", "idle-old", { last_run_status: "completed", created_at: ago(5000), updated_at: ago(4000) }),
    ];
    const tree = buildTree(input({ subs }));
    assert.deepEqual(childIds(tree, "agent:alpha"), ["idle-old", "open-a", "open-b", "done-0", "done-1", "done-2", "done-3", "done-4", "done-5"]);
    assert.equal(node(tree, "agent:alpha").more, 3);
    assert.equal("more" in node(tree, "open-a"), false);
    const few = buildTree(input({ subs: subs.slice(0, 2) }));
    assert.equal("more" in node(few, "agent:alpha"), false);
  });

  test("peer links between birds in the tree only", () => {
    const tree = buildTree(
      input({
        birds: [bird("alpha"), bird("beta")],
        peers: [
          { from: "alpha", to: "beta", count: 3, lastAt: ago(60) },
          { from: "beta", to: "alpha", count: 1, lastAt: ago(30) },
          { from: "alpha", to: "archived", count: 2, lastAt: ago(30) },
        ],
      }),
    );
    assert.deepEqual(tree.links, [
      { from: "agent:alpha", to: "agent:beta", kind: "peer", count: 3, lastAt: ago(60) },
      { from: "agent:beta", to: "agent:alpha", kind: "peer", count: 1, lastAt: ago(30) },
    ]);
  });

  test("thread links: a bird's current or past thread is the bird, a shown thread is its node; the receiver itself and its parent are skipped; duplicates merge", () => {
    const view = new View();
    const child = view.addHelper("lead", { childThreadId: "thread:subagent:9" });
    view.senderMap.set("lead", [
      { senderThreadId: "alpha-old", count: 2, lastAt: ago(100) },
      { senderThreadId: "thread-beta", count: 2, lastAt: ago(50) },
      { senderThreadId: "beta-old", count: 1, lastAt: ago(40) },
      { senderThreadId: "lead", count: 1, lastAt: ago(1) },
    ]);
    view.senderMap.set("thread-alpha", [{ senderThreadId: "lead", count: 4, lastAt: ago(20) }]);
    view.senderMap.set(child.childThreadId!, [{ senderThreadId: "lead", count: 1, lastAt: ago(45) }]);
    view.senderMap.set("thread-beta", [{ senderThreadId: child.childThreadId!, count: 1, lastAt: ago(44) }]);
    const tree = buildTree(
      input({
        birds: [bird("alpha"), bird("beta")],
        subs: [sub("alpha", "lead", { linked: 1 })],
        owners: new Map([["alpha-old", "alpha"], ["beta-old", "beta"], ["thread-alpha", "alpha"], ["thread-beta", "beta"]]),
        t3: view,
      }),
    );
    assert.deepEqual(tree.links, [
      { from: "agent:beta", to: "lead", kind: "thread", count: 3, lastAt: ago(40) },
      { from: "lead", to: "agent:alpha", kind: "thread", count: 4, lastAt: ago(20) },
      { from: child.childThreadId!, to: "agent:beta", kind: "thread", count: 1, lastAt: ago(44) },
    ]);
    assert.ok(view.sinceSeen.every((since) => since === ago(24 * 60)));
  });

  test("outside threads: under the bird of their project, else the receiver's bird, running from their latest run; deleted, child and unknown threads are left out; at most 12", () => {
    const view = new View();
    view.addThread("orchestrator", { title: "RVN orchestrator" });
    view.roots.set("orchestrator", "/projects/beta");
    view.runs.set("orchestrator", "run-o");
    view.addThread("stranger", { title: "Somebody\nelse" });
    view.addThread("gone", { deleted: true });
    view.addThread("someones-child", { parentThreadId: "somewhere" });
    view.senderMap.set("lead", [
      { senderThreadId: "orchestrator", count: 5, lastAt: ago(10) },
      { senderThreadId: "stranger", count: 1, lastAt: ago(11) },
      { senderThreadId: "gone", count: 1, lastAt: ago(12) },
      { senderThreadId: "someones-child", count: 1, lastAt: ago(13) },
      { senderThreadId: "unknown", count: 1, lastAt: ago(14) },
    ]);
    const tree = buildTree(input({ birds: [bird("alpha"), bird("beta")], subs: [sub("alpha", "lead", { linked: 1 })], t3: view }));
    assert.deepEqual(node(tree, "orchestrator"), { id: "orchestrator", parent: "agent:beta", agentId: "beta", kind: "outside", title: "RVN orchestrator", status: "running", background: false, activity: null, link: "link:orchestrator", startedAt: ago(500), endedAt: null });
    assert.equal(node(tree, "stranger").parent, "agent:alpha");
    assert.equal(node(tree, "stranger").title, "Somebody else");
    assert.equal(node(tree, "stranger").status, "idle");
    assert.deepEqual(tree.links.map((l) => [l.from, l.to, l.count]), [["orchestrator", "lead", 5], ["stranger", "lead", 1]]);
    assert.equal(tree.nodes.some((n) => ["gone", "someones-child", "unknown"].includes(n.id)), false);

    const many = new View();
    many.senderMap.set("lead", Array.from({ length: MAX_OUTSIDE + 3 }, (_, i) => ({ senderThreadId: many.addThread(`o-${String(i).padStart(2, "0")}`), count: 1, lastAt: ago(i) })));
    const capped = buildTree(input({ subs: [sub("alpha", "lead")], t3: many }));
    assert.equal(capped.nodes.filter((n) => n.kind === "outside").length, MAX_OUTSIDE);
    assert.equal(capped.links.length, MAX_OUTSIDE);
  });

  test("the tree stops at 400 nodes", () => {
    const subs = Array.from({ length: MAX_NODES + 50 }, (_, i) => sub("alpha", `s-${String(i).padStart(4, "0")}`));
    const tree = buildTree(input({ birds: [bird("alpha"), bird("beta")], subs }));
    assert.equal(tree.nodes.length, MAX_NODES);
    assert.deepEqual(tree.nodes.slice(0, 2).map((n) => n.id), ["agent:alpha", "agent:beta"]);
  });

  test("titles are one line of at most 120 characters; a result's first line loses Markdown marks", () => {
    const tree = buildTree(input({ subs: [sub("alpha", "long", { title: `Line one\nline two ${"y".repeat(200)}` })] }));
    const title = node(tree, "long").title;
    assert.equal(title.length, 120);
    assert.ok(title.startsWith("Line one line two "));
    assert.ok(title.endsWith("…"));
    assert.equal(plainLine("\n\n# **Bold** and __strong__, `code`, *it* and _em_, snake_case_name stays, 2 * 3 * 4\nnext"), "Bold and strong, code, it and em, snake_case_name stays, 2 * 3 * 4");
  });

  test("without T3 the tree is what Crew alone knows: birds, sub-agent rows and peer links", () => {
    const tree = buildTree(input({ birds: [bird("alpha", { status: "working" }), bird("beta")], subs: [sub("alpha", "lead")], peers: [{ from: "alpha", to: "beta", count: 1, lastAt: ago(5) }] }));
    assert.deepEqual(tree.nodes.map((n) => [n.id, n.status, n.activity]), [["agent:alpha", "running", null], ["agent:beta", "idle", null], ["lead", "running", null]]);
    assert.equal(tree.links.length, 1);
  });
});

describe("Flock tree source", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("builds from the store, the agent views and the fake T3; a T3 read error falls back to what Crew knows and is logged once per message", async () => {
    app = makeApp();
    const { alpha, beta } = await boot(app);
    const lead = app.fake.createThread({ title: "Lead", projectRoot: app.agents.config("alpha").projectRoot });
    app.store.addSub({ thread_id: lead, agent_id: "alpha", title: "Lead", project_root: "/p", branch: null, link: app.fake.link(lead), model: null, state: "active", linked: 1, last_run_status: "completed" });
    const { childThreadId } = app.fake.addHelper(alpha, { title: "Looks around", progress: "Running ls" });
    const taskId = app.fake.addBackgroundTask(lead, { description: "Watch CI", command: "gh run watch" });
    app.fake.inject(lead, "Привет", "agent", beta);
    app.store.addPeerMessage({ conversation: null, from: "alpha", to: "beta", text: "hi", task: null });
    const tree = app.tree.build();
    assert.deepEqual(tree.nodes.map((n) => [n.id, n.parent, n.kind, n.status]), [
      ["agent:alpha", null, "bird", "idle"],
      ["agent:beta", null, "bird", "idle"],
      [lead, "agent:alpha", "linked", "idle"],
      [childThreadId, "agent:alpha", "helper", "running"],
      [`task:${lead}:${taskId}`, lead, "task", "running"],
    ]);
    assert.equal(tree.nodes.find((n) => n.id === childThreadId)!.background, true);
    assert.deepEqual(tree.links.map((l) => [l.kind, l.from, l.to, l.count]), [["peer", "agent:alpha", "agent:beta", 1], ["thread", "agent:beta", lead, 1]]);
    assert.equal(tree.nodes[0]!.link, app.fake.link(alpha));
    assert.equal(tree.nodes[0]!.startedAt, app.store.agentThreadStartedAt(alpha));

    app.fake.dbError = "database is locked";
    const fallback = app.tree.build();
    assert.deepEqual(fallback.nodes.map((n) => n.id), ["agent:alpha", "agent:beta", lead]);
    assert.deepEqual(fallback.links.map((l) => l.kind), ["peer"]);
    app.tree.build();
    app.fake.dbError = "disk I/O error";
    app.tree.build();
    assert.deepEqual(app.store.events("tree-error", 10).map((e) => (e.detail as { error: string }).error).sort(), ["T3 database: database is locked", "T3 database: disk I/O error"]);
  });
});
