import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { correctedLine, fixMessage, parseMemory } from "../server/memory.ts";
import { boot, makeApp, sentTo, type TestApp, waitFor } from "./helpers.ts";

const MEMORY = `# Memory

## Standing rules
- Every feature on web and phone.
- Never present guesses as facts;
  say "I don't know, checking" instead.
- Every feature on web and phone.

## Facts
- The repository is on GitHub, private.
`;

const RECENT = `# Recent

- 2026-12-01 · portal · It is ready and waits for a yes.
  It also waits for the board.
- 2026-12-01 · The board is updated.
(none)
`;

const TASK = "# Live calls\n\n## State\n- A sub-agent is fixing the delay; its report is due.\n- Older line.\n\n## Decisions\n";

const texts = (over: Partial<Parameters<typeof parseMemory>[0]> = {}) => ({
  memory: MEMORY,
  recent: RECENT,
  decisions: "",
  tasks: [
    { slug: "call-latency", file: "tasks/call-latency.md", title: "Live calls", state: "A sub-agent is fixing the delay; its report is due." },
    { slug: "ideas", file: "tasks/ideas.md", title: "Feature ideas", state: "" },
  ],
  ...over,
});

function decisions(count: number): string {
  const lines = ["# Decisions", "Decisions about the whole area, dated."];
  for (let i = 1; i <= count; i += 1) lines.push(`- 2026-11-${String(i).padStart(2, "0")} Decision number ${i}.`);
  lines.push("- 2026-12-02 14:18 Andrei approved the cleanup.");
  return `${lines.join("\n")}\n`;
}

describe("memory view: parsing", () => {
  test("rules, open tasks, facts, recent lines and the last replaced lines, each with its file; duplicates keep their own ids", () => {
    const { sections, lines } = parseMemory(texts({ decisions: decisions(12) }));
    assert.deepEqual(
      sections.map((s) => [s.key, s.title, s.file, s.items.length]),
      [
        ["rules", "Standing rules", "memory.md", 3],
        ["tasks", "Open tasks", "tasks", 2],
        ["other", "Facts", "memory.md", 1],
        ["now", "Recent", "recent.md", 2],
        ["decisions", "Recently replaced", "decisions.md", 10],
      ],
    );
    const [rules, tasks, facts, recent, replaced] = sections;
    assert.deepEqual(
      rules!.items.map((i) => i.text),
      ["Every feature on web and phone.", 'Never present guesses as facts; say "I don\'t know, checking" instead.', "Every feature on web and phone."],
    );
    assert.equal(rules!.items[2]!.id, `${rules!.items[0]!.id}-2`);
    assert.match(rules!.items[0]!.id, /^m[0-9a-f]{12}$/);
    const state = "A sub-agent is fixing the delay; its report is due.";
    assert.deepEqual(tasks!.items[0], { id: tasks!.items[0]!.id, text: state, task: "call-latency", title: "Live calls", state });
    assert.deepEqual([lines.get(tasks!.items[0]!.id)!.file, lines.get(tasks!.items[0]!.id)!.section], ["tasks/call-latency.md", "State"]);
    assert.deepEqual([tasks!.items[1]!.task, tasks!.items[1]!.title, tasks!.items[1]!.state], ["ideas", "Feature ideas", undefined]);
    assert.deepEqual(facts!.items.map((i) => i.text), ["The repository is on GitHub, private."]);
    assert.deepEqual(recent!.items.map((i) => i.text), ["2026-12-01 · portal · It is ready and waits for a yes. It also waits for the board.", "2026-12-01 · The board is updated."]);
    assert.deepEqual(replaced!.items.slice(0, 3).map((i) => [i.date, i.text]), [
      ["2026-12-02 14:18", "Andrei approved the cleanup."],
      ["2026-11-12", "Decision number 12."],
      ["2026-11-11", "Decision number 11."],
    ]);
    assert.equal(replaced!.items.at(-1)!.text, "Decision number 4.");
  });

  test("ids stay the same when other lines change, and missing files give empty sections", () => {
    const before = parseMemory(texts());
    const after = parseMemory(texts({ tasks: texts().tasks.slice(0, 1), memory: MEMORY.replace("## Standing rules\n", "## Standing rules\n- A new rule.\n") }));
    const ids = (parsed: ReturnType<typeof parseMemory>) => new Set(parsed.sections.flatMap((s) => s.items.map((i) => i.id)));
    const kept = [...ids(before)].filter((id) => ids(after).has(id));
    assert.equal(kept.length, ids(before).size - 1);
    const empty = parseMemory({ memory: "", recent: "", decisions: "", tasks: [] });
    assert.deepEqual(empty.sections.map((s) => [s.key, s.items.length]), [["rules", 0], ["tasks", 0], ["now", 0], ["decisions", 0]]);
  });

  test("the message to the agent quotes the whole line, and a corrected decision keeps its date", () => {
    const parsed = parseMemory(texts({ decisions: decisions(1) }));
    const decision = parsed.lines.get(parsed.sections.at(-1)!.items[0]!.id)!;
    assert.equal(correctedLine(decision, "Andrei approved it for next week."), "2026-12-02 14:18 Andrei approved it for next week.");
    assert.equal(correctedLine(decision, "2026-12-03 Moved."), "2026-12-03 Moved.");
    assert.equal(
      fixMessage({ action: "correct", line: decision, text: "Andrei approved it for next week." }, "[Andrei · memory]"),
      [
        "[Andrei · memory]",
        'He looked at what you remember (Crew\'s "What I remember") and corrected this line of decisions.md, «Recently replaced»:',
        "«2026-12-02 14:18 Andrei approved the cleanup.»",
        "It should say:",
        "«2026-12-02 14:18 Andrei approved it for next week.»",
        "Change it in your memory files, and in anything that repeats it, and act on the corrected version from now on. Then reply (silent).",
        "Only if this would break something he must know about, say so in one sentence instead.",
      ].join("\n"),
    );
    const rule = parsed.lines.get(parsed.sections[0]!.items[0]!.id)!;
    assert.equal(
      fixMessage({ action: "forget", line: rule, text: null }, "[Andrei · memory]"),
      [
        "[Andrei · memory]",
        'He looked at what you remember (Crew\'s "What I remember") and asks you to forget this line of memory.md, «Standing rules»:',
        "«Every feature on web and phone.»",
        "Take it out of your memory files with crew forget, and out of anything that repeats it, and stop following it from now on. Then reply (silent).",
        "Only if this would break something he must know about, say so in one sentence instead.",
      ].join("\n"),
    );
  });
});

type Frame = { t: string; [key: string]: any };

class Client {
  readonly frames: Frame[] = [];
  readonly socket: WebSocket;

  constructor(port: number) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") this.frames.push(JSON.parse(event.data) as Frame);
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve());
      this.socket.addEventListener("error", () => reject(new Error("ws error")));
    });
  }

  send(frame: object): void {
    this.socket.send(JSON.stringify(frame));
  }

  find(predicate: (frame: Frame) => boolean): Promise<Frame> {
    return waitFor(() => this.frames.find(predicate));
  }

  count(predicate: (frame: Frame) => boolean): number {
    return this.frames.filter(predicate).length;
  }
}

describe("memory view: frames", () => {
  let app: TestApp;
  const clients: Client[] = [];
  afterEach(async () => {
    for (const client of clients.splice(0)) client.socket.close();
    await app?.cleanup();
  });

  async function connect(): Promise<{ alpha: string; port: number }> {
    app = makeApp({ env: { CREW_POLL_MS: "40" } });
    const { alpha } = await boot(app);
    writeFileSync(join(app.fx.home, "agents/alpha/memory/memory.md"), MEMORY);
    writeFileSync(join(app.fx.home, "agents/alpha/memory/recent.md"), RECENT);
    writeFileSync(join(app.fx.home, "agents/alpha/memory/tasks/call-latency.md"), TASK);
    writeFileSync(join(app.fx.home, "agents/alpha/memory/decisions.md"), decisions(2));
    const port = await app.listen();
    return { alpha, port };
  }

  async function client(port: number): Promise<Client> {
    const c = new Client(port);
    clients.push(c);
    await c.open();
    await c.find((f) => f.t === "snapshot");
    return c;
  }

  test("memory.get answers with the view and keeps it fresh; memory.fix forgets through the agent, shows pending, then done once the line is gone", async () => {
    const { alpha, port } = await connect();
    const page = await client(port);
    const other = await client(port);
    page.send({ t: "memory.get", agentId: "alpha" });
    const first = await page.find((f) => f.t === "memory");
    assert.equal(first.memory.agentId, "alpha");
    assert.deepEqual(first.memory.sections.map((s: { key: string }) => s.key), ["rules", "tasks", "other", "now", "decisions"]);
    assert.match(first.memory.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
    const rule = first.memory.sections[0].items[1];
    other.send({ t: "memory.get", agentId: "alpha" });
    await other.find((f) => f.t === "memory");

    page.send({ t: "memory.fix", clientId: "fix-1", agentId: "alpha", itemId: rule.id, action: "forget" });
    assert.deepEqual(await page.find((f) => f.t === "ack" && f.clientId === "fix-1"), { t: "ack", clientId: "fix-1" });
    await waitFor(() => sentTo(app, alpha).some((text) => text.startsWith("[Andrei · memory]")));
    const sent = sentTo(app, alpha).find((text) => text.startsWith("[Andrei · memory]"))!;
    assert.match(sent, /forget this line of memory\.md, «Standing rules»:\n«Never present guesses as facts; say "I don't know, checking" instead\.»/);
    const pending = await other.find((f) => f.t === "memory" && f.memory.sections[0].items[1].pending);
    assert.deepEqual(pending.memory.sections[0].items[1].pending, { action: "forget", text: null, at: app.clock.now().toISOString() });
    const notice = app.store.recentMessages("alpha", 10).filter((m) => m.kind === "notice").at(-1)!;
    assert.equal(notice.body.text, 'Asked Alpha to forget: «Never present guesses as facts; say "I don\'t know, checking" instead.»');
    assert.equal(app.store.events("memory-fix").length, 1);
    assert.ok(app.store.agent("alpha")!.last_andrei_at);

    page.send({ t: "memory.fix", clientId: "fix-1", agentId: "alpha", itemId: rule.id, action: "forget" });
    await waitFor(() => page.count((f) => f.t === "ack" && f.clientId === "fix-1") === 2);
    assert.equal(app.store.events("memory-fix").length, 1);

    writeFileSync(join(app.fx.home, "agents/alpha/memory/memory.md"), MEMORY.replace(/- Never present[^\n]*\n[^\n]*\n/, ""));
    const done = await other.find((f) => f.t === "memory" && f.memory.sections[0].items.length === 2);
    assert.ok(done.memory.sections[0].items.every((item: { pending?: unknown }) => !item.pending));
    assert.equal(app.store.events("memory-fix-done").length, 1);
    assert.deepEqual(app.store.openMemoryFixes("alpha"), []);
  });

  test("memory.fix correct: refused for a changed line, an empty or unchanged text; a newer fix of the same line replaces the older one", async () => {
    const { alpha, port } = await connect();
    const page = await client(port);
    page.send({ t: "memory.get", agentId: "alpha" });
    const view = (await page.find((f) => f.t === "memory")).memory;
    const task = view.sections[1].items[0];
    const fact = view.sections[2].items[0];
    const decision = view.sections.at(-1).items[0];

    page.send({ t: "memory.fix", clientId: "bad-1", agentId: "alpha", itemId: "m000000000000", action: "forget" });
    page.send({ t: "memory.fix", clientId: "bad-2", agentId: "alpha", itemId: task.id, action: "correct", text: "   " });
    page.send({ t: "memory.fix", clientId: "bad-3", agentId: "alpha", itemId: task.id, action: "correct", text: task.text });
    page.send({ t: "memory.fix", clientId: "bad-4", agentId: "alpha", itemId: task.id, action: "correct", text: "x".repeat(1001) });
    page.send({ t: "memory.fix", clientId: "bad-5", agentId: "alpha", itemId: task.id, action: "rewrite" });
    for (const [id, error] of [
      ["bad-1", "This line has changed. Look again."],
      ["bad-2", "Write the corrected line, up to 1000 characters."],
      ["bad-3", "Write the corrected line, up to 1000 characters."],
      ["bad-4", "Write the corrected line, up to 1000 characters."],
      ["bad-5", "This line has changed. Look again."],
    ]) {
      assert.equal((await page.find((f) => f.t === "ack" && f.clientId === id)).error, error);
    }
    assert.equal(app.store.events("memory-fix").length, 0);

    page.send({ t: "memory.fix", clientId: "ok-1", agentId: "alpha", itemId: task.id, action: "correct", text: "The delay is fixed,  the report is in." });
    await page.find((f) => f.t === "ack" && f.clientId === "ok-1");
    const sent = await waitFor(() => sentTo(app, alpha).find((text) => text.includes("«The delay is fixed, the report is in.»")));
    assert.match(sent, /corrected this line of tasks\/call-latency\.md, «State»:/);
    page.send({ t: "memory.fix", clientId: "ok-2", agentId: "alpha", itemId: fact.id, action: "correct", text: "The repository is on GitHub, public." });
    page.send({ t: "memory.fix", clientId: "ok-3", agentId: "alpha", itemId: fact.id, action: "forget" });
    await page.find((f) => f.t === "memory" && f.memory.sections[2].items[0].pending?.action === "forget");
    assert.equal(app.store.openMemoryFixes("alpha").length, 2);

    page.send({ t: "memory.fix", clientId: "ok-4", agentId: "alpha", itemId: decision.id, action: "forget" });
    const gone = await page.find((f) => f.t === "memory" && f.memory.sections.at(-1).items.length === 2);
    assert.ok(gone.memory.sections.at(-1).items.every((item: { text: string }) => item.text !== decision.text), "a line of the archive is gone at once");
  });

  test("a fix the agent leaves alone for a day is dropped; memory.get null stops the updates; an unknown agent gets null", async () => {
    const { port } = await connect();
    const page = await client(port);
    page.send({ t: "memory.get", agentId: "nobody" });
    assert.deepEqual(await page.find((f) => f.t === "memory"), { t: "memory", agentId: "nobody", memory: null });
    page.send({ t: "memory.get", agentId: "alpha" });
    const view = (await page.find((f) => f.t === "memory" && f.memory)).memory;
    const fact = view.sections[2].items[0];
    page.send({ t: "memory.fix", clientId: "f", agentId: "alpha", itemId: fact.id, action: "forget" });
    await page.find((f) => f.t === "memory" && f.memory?.sections[2].items[0].pending);
    app.clock.advance(24 * 60 * 60 * 1000 + 1);
    writeFileSync(join(app.fx.home, "agents/alpha/memory/decisions.md"), decisions(3));
    const dropped = await page.find((f) => f.t === "memory" && f.memory?.sections.at(-1).items.length === 4);
    assert.equal(dropped.memory.sections[2].items[0].pending, undefined);
    assert.equal(app.store.events("memory-fix-expired").length, 1);
    page.send({ t: "memory.get", agentId: null });
    await waitFor(() => app.ws.memoryWatch.size === 0);
    const before = page.count((f) => f.t === "memory");
    writeFileSync(join(app.fx.home, "agents/alpha/memory/memory.md"), `${MEMORY}\n## Extra\n- More.\n`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(page.count((f) => f.t === "memory"), before);
  });
});
