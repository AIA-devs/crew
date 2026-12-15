import { strict as assert } from "node:assert";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { setOwnerName } from "../server/protocol.ts";
import { callPrompt, SpeakFirst, spokenText } from "../server/speakfirst.ts";
import { FakeT3 } from "../server/t3/fake.ts";

setOwnerName("Andrei");

const root = mkdtempSync(join(tmpdir(), "crew-speakfirst-"));
const projects = join(root, "projects");
mkdirSync(join(projects, "-home-p"), { recursive: true });
after(() => rmSync(root, { recursive: true, force: true }));

const CALL = "[Andrei · call · Wed 2026-12-02 14:46]\nзапусти тесты";
let files = 0;

function transcript(dir = join(projects, "-home-p")) {
  const path = join(dir, `s${(files += 1)}.jsonl`);
  writeFileSync(path, `${JSON.stringify({ type: "queue-operation", operation: "enqueue", content: CALL })}\n`);
  const add = (entry: object) => appendFileSync(path, `${JSON.stringify(entry)}\n`);
  return {
    path,
    prompt: (promptId: string, text: string) => add({ type: "user", promptId, message: { role: "user", content: text } }),
    say: (text: string) => add({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }),
    think: (text: string) => add({ type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: text }] } }),
    tool: (id: string) => add({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: {} }] } }),
    blob: (bytes: number) => add({ type: "api-request-blob", message: { role: "assistant", content: "x".repeat(bytes) } }),
    raw: (text: string) => appendFileSync(path, text),
    result: (promptId: string, id: string) => add({ type: "user", promptId, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } }),
  };
}

function setup(opts: { inCall?: boolean; waitMs?: number; more?: string[] } = {}) {
  let offset = 0;
  const logged: { kind: string; agentId: string; detail: Record<string, unknown> }[] = [];
  const t3 = new FakeT3();
  const state = { inCall: opts.inCall ?? true };
  const gate = new SpeakFirst({
    t3,
    transcriptsDir: projects,
    moreTranscriptsDirs: () => opts.more ?? [],
    agentForThread: (threadId) => (threadId === "thread-alpha" ? "alpha" : null),
    inCall: () => state.inCall,
    log: (kind, agentId, detail) => logged.push({ kind, agentId, detail: detail as Record<string, unknown> }),
    waitMs: opts.waitMs ?? 300,
    pollMs: 10,
    now: () => Date.now() + offset,
  });
  const input = (path: string, promptId: string, toolUseId: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: "PreToolUse", session_id: "s", transcript_path: path, prompt_id: promptId, tool_use_id: toolUseId, tool_name: "Bash", ...extra });
  return { gate, t3, state, logged, input, tick: (ms: number) => (offset += ms) };
}

const denied = (decision: object) => (decision as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision === "deny";

describe("speak first in call turns (PreToolUse hook)", () => {
  test("call headers, spoken text and what is not spoken", () => {
    assert.equal(callPrompt(CALL), true);
    assert.equal(callPrompt("[Andrei · call]\nалло"), true);
    assert.equal(callPrompt("[Crew · new context]\n…\nNow handle this message in this same turn:\n[Andrei · call · Wed 2026-12-02 14:46]\nпривет"), true);
    assert.equal(callPrompt("[Andrei · call ended]\nThe call is over."), false);
    assert.equal(callPrompt("[Crew · during the call, he is on the line and silent] If any of this…"), false);
    assert.equal(callPrompt("[Andrei · text · Wed 2026-12-02 14:46]\nзвонил тебе"), false);
    assert.equal(spokenText("[[topic: checks]]\nДа, запускаю."), true);
    assert.equal(spokenText("[[topic: checks]]\n"), false);
    assert.equal(spokenText("(silent)"), false);
    assert.equal(spokenText("[[topic: x]]\n(silent)"), false);
    assert.equal(spokenText("[[topic: x]]\nОн просто соглашается.\n\n(Silent)"), false);
    assert.equal(spokenText("[[topic: x]]\nОтвечу (silent), если нечего сказать."), true);
  });

  test("outside a call nothing is read or held", async () => {
    const { gate, logged, input } = setup({ inCall: false });
    const file = transcript();
    file.prompt("p1", CALL);
    file.tool("t1");
    assert.deepEqual(await gate.decide(input(file.path, "p1", "t1"), "thread-alpha"), {});
    assert.deepEqual(logged, []);
  });

  test("a tool call before any spoken text in a call turn is refused; tools of that response too; the next try goes through", async () => {
    const { gate, logged, input, tick } = setup();
    const file = transcript();
    file.prompt("p1", CALL);
    file.think("He wants the tests run, start a sub-agent");
    file.say("[[topic: checks]]");
    file.tool("t1");
    file.tool("t2");
    const first = await gate.decide(input(file.path, "p1", "t1"), "thread-alpha");
    assert.equal(denied(first), true);
    assert.match((first as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason, /Andrei hears nothing until you write text/);
    assert.equal(denied(await gate.decide(input(file.path, "p1", "t2"), "thread-alpha")), true, "a parallel tool call of the same response");
    tick(4000);
    file.result("p1", "t1");
    file.tool("t3");
    assert.deepEqual(await gate.decide(input(file.path, "p1", "t3"), "thread-alpha"), {}, "refused once per prompt, never a dead end");
    assert.deepEqual(
      logged.map((entry) => [entry.kind, entry.agentId, entry.detail.decision, entry.detail.why]),
      [
        ["speak-first", "alpha", "deny", "no text yet"],
        ["speak-first", "alpha", "deny", "no text yet"],
        ["speak-first", "alpha", "allow", "denied once already"],
      ],
    );
  });

  test("text before the tool lets it through; words he adds mid-turn need a new sentence", async () => {
    const { gate, input } = setup();
    const file = transcript();
    file.prompt("p1", CALL);
    file.say("[[topic: checks]]\nДа, запускаю.");
    file.tool("t1");
    assert.deepEqual(await gate.decide(input(file.path, "p1", "t1"), "thread-alpha"), {});
    file.result("p1", "t1");
    file.prompt("p2", "[Andrei · call · Wed 2026-12-02 14:47]\nи линтер тоже");
    file.tool("t2");
    assert.equal(denied(await gate.decide(input(file.path, "p2", "t2"), "thread-alpha")), true);
    file.say("И линтер запущу.");
    file.tool("t3");
    assert.deepEqual(await gate.decide(input(file.path, "p2", "t3"), "thread-alpha"), {});
  });

  test("other turns, sub-agents and other threads are never held", async () => {
    const { gate, input } = setup();
    const file = transcript();
    file.prompt("p1", "[Andrei · call ended]\nThe call is over. Record the decisions from this call in memory, then reply (silent).");
    file.tool("t1");
    assert.deepEqual(await gate.decide(input(file.path, "p1", "t1"), "thread-alpha"), {});
    file.prompt("p2", CALL);
    file.tool("t2");
    assert.deepEqual(await gate.decide(input(file.path, "p2", "t2", { agent_id: "sub-1" }), "thread-alpha"), {}, "a sub-agent inside the session");
    assert.deepEqual(await gate.decide(input(file.path, "p2", "t2"), "thread-other"), {}, "not a super agent thread");
    assert.deepEqual(await gate.decide(input(file.path, "p2", "t2"), ""), {}, "no thread header");
    assert.deepEqual(await gate.decide({ ...input(file.path, "p2", "t2"), hook_event_name: "PostToolUse" }, "thread-alpha"), {});
  });

  test("text that T3 already has counts before Claude Code writes it to its transcript", async () => {
    const { gate, t3, input } = setup({ waitMs: 5000 });
    const threadId = t3.createThread({ title: "alpha", threadId: "thread-alpha" });
    await t3.send(threadId, "[Andrei · text]\nраньше");
    t3.reply(threadId, "ok");
    await t3.send(threadId, CALL);
    t3.narrate(threadId, "Да, запускаю.");
    const file = transcript();
    file.prompt("p1", CALL);
    const started = Date.now();
    assert.deepEqual(await gate.decide(input(file.path, "p1", "t1"), "thread-alpha"), {});
    assert.ok(Date.now() - started < 1000, "no waiting for the transcript");
  });

  test("it waits for Claude Code to write the tool call, and lets it through when that takes too long", async () => {
    const { gate, input } = setup({ waitMs: 2000 });
    const file = transcript();
    file.prompt("p1", CALL);
    setTimeout(() => file.tool("t1"), 60);
    assert.equal(denied(await gate.decide(input(file.path, "p1", "t1"), "thread-alpha")), true);
    const late = setup({ waitMs: 0 });
    const other = transcript();
    other.prompt("p1", CALL);
    assert.deepEqual(await late.gate.decide(late.input(other.path, "p1", "t9"), "thread-alpha"), {});
    assert.equal(late.logged.at(-1)!.detail.why, "tool call not written yet");
  });

  test("a prompt far back behind large entries is found, and lines written in parts are read whole", async () => {
    const { gate, input } = setup({ waitMs: 2000 });
    const file = transcript();
    file.prompt("p1", CALL);
    file.blob(700 * 1024);
    const line = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } });
    setTimeout(() => file.raw(line.slice(0, 40)), 40);
    setTimeout(() => file.raw(`${line.slice(40)}\n`), 120);
    assert.equal(denied(await gate.decide(input(file.path, "p1", "t1"), "thread-alpha")), true);
  });

  test("a transcript outside Claude's folder, a missing file or a prompt it cannot find never blocks", async () => {
    const { gate, input, logged } = setup();
    const outside = join(root, "elsewhere");
    mkdirSync(outside, { recursive: true });
    const stray = transcript(outside);
    stray.prompt("p1", CALL);
    stray.tool("t1");
    assert.deepEqual(await gate.decide(input(stray.path, "p1", "t1"), "thread-alpha"), {});
    assert.deepEqual(await gate.decide(input(join(projects, "-home-p", "../../elsewhere/x.jsonl"), "p1", "t1"), "thread-alpha"), {});
    assert.deepEqual(await gate.decide(input(join(projects, "-home-p", "missing.jsonl"), "p1", "t1"), "thread-alpha"), {});
    const file = transcript();
    file.prompt("p1", CALL);
    file.tool("t1");
    assert.deepEqual(await gate.decide(input(file.path, "other-prompt", "t1"), "thread-alpha"), {});
    assert.equal(logged.at(-1)!.detail.why, "prompt not found");
  });

  test("a super agent moved to another Claude subscription writes its transcript under that profile's folder, which counts too", async () => {
    const other = join(root, "claude-micro1", "projects");
    mkdirSync(join(other, "-home-p"), { recursive: true });
    const { gate, input } = setup({ more: [other] });
    const file = transcript(join(other, "-home-p"));
    file.prompt("p1", CALL);
    file.tool("t1");
    assert.equal(denied(await gate.decide(input(file.path, "p1", "t1"), "thread-alpha")), true);
  });
});
