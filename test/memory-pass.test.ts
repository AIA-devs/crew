import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { MemoryDoc } from "../server/memoryDoc.ts";
import { readPassFiles } from "../server/memoryFiles.ts";
import { moveMemory, planMove, undoMove } from "../server/memoryMove.ts";
import { applyPass, correctionPrompt, isRule, LINE_MAX, parsePass, type PassInput, passPrompt, PROMPT_MAX, recall, refsOf, type Said, takePart, tombstone } from "../server/memoryPass.ts";
import { conversation } from "../server/memorySaid.ts";
import { setOwnerName } from "../server/protocol.ts";
import { type AgentsArg, boot, makeApp, sentTo, tempDir, type TestApp, waitFor } from "./helpers.ts";

const MIN = 60_000;
const day = (at: string) => at.slice(0, 10);
const stamp = (at: string) => at.slice(0, 16);

const MEMORY = `# Memory

## Standing rules
- Answer in one sentence. («отвечай одним предложением», 2026-11-20)
- No meetings before noon.

## Facts
- The shop has three testers.
- The site runs on the old server.
`;

const RECENT = `# Recent

- 2026-11-30 · shop · Waits for the letter from the bank.
- 2026-11-30 · Promised to compare two printers.
`;

const TASK = "# shop\n\n## State\n- Being built by a sub-agent. (2026-11-30)\n\n## Decisions\n- 2026-11-29: Blue buttons. («кнопки пусть будут синие»)\n\n## Goal\n\n## Facts\n\n## Sub-agent\n";

const said = (id: string, who: Said["who"], text: string, minute: number, topic: string | null = "shop"): Said => ({ id, who, text, topic, at: new Date(Date.parse("2026-12-01T10:00:00.000Z") + minute * MIN).toISOString() });

function input(over: Partial<PassInput> = {}): PassInput {
  return {
    name: "Alpha",
    files: { memory: MEMORY, recent: RECENT, archive: "# Decisions\n", tasks: [{ slug: "shop", file: "tasks/shop.md", text: TASK }] },
    otherTasks: [],
    said: [
      said("#1", "owner", "Кнопки сделай зелёные, синие мне разонравились", 0),
      said("#2", "agent", "Сделаю зелёные.", 1),
      said("@1", "report", "[Sub-agent x · done]\nThe shop is built and deployed. Five testers are in.", 2),
      said("#3", "owner", "И можешь отвечать подробно, не одним предложением", 3, null),
    ],
    forgotten: [],
    decisions: false,
    more: false,
    stamp,
    ...over,
  };
}

const run = (from: PassInput, answer: object) => applyPass(from, refsOf(from.files), parsePass(JSON.stringify({ changes: [], recent: [], left: [], ...answer }))!, day, "2026-12-02");
const KEEP = { recent: [{ text: "Waits for the letter from the bank.", task: "shop", from: ["n1"] }, { text: "Promised to compare two printers.", from: ["n2"] }] };

describe("the memory pass: what it may write", () => {
  beforeEach(() => setOwnerName("Andrei"));

  test("a change names its message; the date and his words are added; the old line goes to the archive with its date", () => {
    const out = run(input(), {
      ...KEEP,
      changes: [
        { do: "replace", line: "t1.1", text: "Built and deployed.", from: ["@1"], why: "done" },
        { do: "replace", line: "t1.2", text: "Green buttons.", from: ["#1"], words: "Кнопки сделай зелёные" },
        { do: "replace", line: "m3", text: "The shop has five testers.", from: ["@1"] },
        { do: "add", file: "tasks/shop.md", section: "Facts", text: "Deployed by a sub-agent.", from: ["@1"] },
      ],
    });
    assert.deepEqual(out.refused, []);
    const [task] = out.files.tasks;
    assert.match(task!.text, /## State\n- Built and deployed\. \(2026-12-01\)\n/);
    assert.match(task!.text, /- 2026-12-01: Green buttons\. \(«Кнопки сделай зелёные»\)\n/);
    assert.doesNotMatch(task!.text, /Blue/);
    assert.match(out.files.memory, /- The shop has five testers\. \(2026-12-01\)\n- The site runs on the old server\.\n/);
    assert.match(out.files.archive, /- 2026-12-02 tasks\/shop\.md, Decisions: 2026-11-29: Blue buttons\. \(«кнопки пусть будут синие»\) → 2026-12-01: Green buttons\./);
    assert.match(out.files.archive, /- 2026-12-02 memory\.md, Facts: The shop has three testers\. → The shop has five testers\./);
    assert.equal(out.files.recent, RECENT, "a line carried on as it is keeps its own date");
  });

  test("a rule of his changes only on his own words, letter for letter; the agent's or a report's word is not enough", () => {
    const rule = (over: object) => run(input(), { ...KEEP, changes: [{ do: "replace", line: "m1", text: "Answer at length.", ...over }] });
    const good = rule({ from: ["#3"], words: "можешь отвечать подробно" });
    assert.deepEqual(good.refused, []);
    assert.match(good.files.memory, /- Answer at length\. \(«можешь отвечать подробно», 2026-12-01\)/);
    for (const over of [{ from: ["#3"] }, { from: ["#3"], words: "отвечай как хочешь" }, { from: ["#2"], words: "Сделаю зелёные." }, { from: ["@1"], words: "Five testers are in" }, { from: ["#99"], words: "x" }, { from: [] }]) {
      const out = rule(over);
      assert.equal(out.refused.length, 1, JSON.stringify(over));
      assert.equal(out.files.memory, MEMORY);
      assert.ok(correctionPrompt(out));
    }
    const removed = run(input(), { ...KEEP, changes: [{ do: "remove", line: "m2", from: ["@1"], why: "never used" }, { do: "remove", line: "t1.2", from: ["#2"], why: "old" }] });
    assert.equal(removed.refused.length, 2, "neither a line under Standing rules nor a decision that quotes him");
    const added = run(input(), { ...KEEP, changes: [{ do: "add", file: "memory.md", section: "Standing rules", text: "Always use green.", from: ["#2"] }] });
    assert.match(added.refused[0]!.why, /needs Andrei's own words/);
  });

  test("a removed rule keeps his words and the message in the archive; a bare yes counts only with the message it answers", () => {
    const gone = run(input(), { ...KEEP, changes: [{ do: "remove", line: "m1", from: ["#3"], words: "можешь отвечать подробно", why: "he took it back" }] });
    assert.match(gone.files.archive, /- 2026-12-02 memory\.md, Standing rules: Answer in one sentence\. .* → removed: he took it back \(«можешь отвечать подробно», 2026-12-01, #3\)\n/);
    assert.deepEqual([gone.applied[0]!.from, gone.applied[0]!.words], [["#3"], "можешь отвечать подробно"]);
    const base = input();
    const asked = { ...base, said: [...base.said, said("#8", "agent", "Отвечать теперь подробно?", 8), said("#9", "owner", "Да", 9)] };
    const yes = (from: string[]) => run(asked, { ...KEEP, changes: [{ do: "replace", line: "m1", text: "Answer at length.", from, words: "Да" }] });
    assert.match(yes(["#9"]).refused[0]!.why, /«Да» alone does not say what Andrei meant/);
    const good = yes(["#8", "#9"]);
    assert.deepEqual(good.refused, []);
    assert.match(good.files.memory, /- Answer at length\. \(«Да», 2026-12-01\)/);
  });

  test("a question taken for a rule or a decision, and words cut off from his doubt, go back to the reader with his sentence; the change stands", () => {
    const talk = [
      said("#1", "owner", "Слушай, почему склад закрыт? Он нам вообще нужен?", 0),
      said("#2.0", "owner", "(in a call) По-моему, витрину лучше делать светлой. А печать чеков отключи.", 1),
    ];
    const out = run(input({ said: talk }), {
      ...KEEP,
      changes: [
        { do: "add", file: "memory.md", section: "Standing rules", text: "The warehouse stays open.", from: ["#1"], words: "почему склад закрыт?" },
        { do: "add", file: "memory.md", section: "Facts", text: "He asked about the warehouse.", from: ["#1"], words: "почему склад закрыт?" },
        { do: "replace", line: "t1.2", text: "A light shop window.", from: ["#2.0"], words: "витрину лучше делать светлой" },
        { do: "add", file: "tasks/shop.md", section: "Decisions", text: "No printed receipts.", from: ["#2.0"], words: "печать чеков отключи" },
      ],
    });
    assert.deepEqual(out.refused, []);
    assert.match(out.files.memory, /The warehouse stays open/);
    assert.deepEqual(out.doubts.map((item) => item.why.split("\n  ")), [
      ["it is a question in his words: did he decide it?", "he said: «Слушай, почему склад закрыт?»"],
      ['left out without "…": «По-моему»', "he said: «По-моему, витрину лучше делать светлой.»"],
    ]);
    assert.match(correctionPrompt(out)!, /Crew took these, but his words may not carry them:\n- add memory\.md «Standing rules»: The warehouse stays open\.\n {2}it is a question/);
    assert.equal(correctionPrompt(run(input(), KEEP)), null);
  });

  test("on the first pass the old decisions.md may add a rule, but never changes or removes one", () => {
    const first = input({ decisions: true });
    const add = run(first, { ...KEEP, changes: [{ do: "add", file: "memory.md", section: "Standing rules", text: "No calls at night (2026-11-01).", from: ["decisions.md"] }] });
    assert.deepEqual(add.refused, []);
    assert.match(add.files.memory, /- No calls at night \(2026-11-01\)\.\n/);
    const change = run(first, { ...KEEP, changes: [{ do: "replace", line: "m1", text: "Answer at length.", from: ["decisions.md"] }, { do: "remove", line: "m2", from: ["decisions.md"], why: "an older decision says so" }] });
    assert.deepEqual(change.refused.map((item) => item.why), Array(2).fill("a rule of Andrei changes only on his own later words"));
    assert.equal(change.files.memory, MEMORY);
  });

  test("a fact that only names a thing in quotes is not a rule of his", () => {
    assert.equal(isRule({ file: "memory.md", section: "Facts", text: "The app is called «Blue Door»." }), false);
    assert.equal(isRule({ file: "memory.md", section: "Facts", text: "The bot stays as it is («бота пока не трогай», 2026-11-20)" }), true);
    assert.equal(isRule({ file: "tasks/x.md", section: "Decisions", text: "2026-12-01: The speech comes from the second vendor. («Да, давай»)" }), true);
    assert.equal(isRule({ file: "memory.md", section: "Facts", text: "The bot answers at night too («да», 2026-11-20)" }), true);
    assert.equal(isRule({ file: "tasks/x.md", section: "State", text: "He said «бота пока не трогай»." }), false);
  });

  test("no line of the old recent.md gets lost: one that is neither kept nor left stays, and the reader is asked again", () => {
    const out = run(input(), { recent: [{ text: "New matter.", from: ["#1"] }], left: [{ line: "n1", why: "the letter came" }] });
    assert.deepEqual(out.missing, ["n2"]);
    assert.equal(out.files.recent, "# Recent\n\n- 2026-12-01 · New matter.\n- 2026-11-30 · Promised to compare two printers.\n");
    assert.match(correctionPrompt(out)!, /neither in "recent" nor in "left": n2/);
    assert.deepEqual(out.earlier, ["2026-12-02 recent.md, -: 2026-11-30 · shop · Waits for the letter from the bank. → removed: the letter came"]);
    const reworded = run(input(), { recent: [{ text: "The bank and the printers are both open.", from: ["n1", "n2"] }] });
    assert.deepEqual(reworded.earlier, RECENT.split("\n").filter((line) => line.startsWith("- ")).map((line) => `2026-12-02 recent.md, -: ${line.slice(2)}`));
    assert.deepEqual(run(input(), KEEP).earlier, []);
  });

  test("invented files, closed tasks, long lines and unknown sources are refused; a line that is there already is not added twice", () => {
    const out = applyPass({ ...input(), closed: ["old"], said: [...input().said, said("#4", "owner", "Старое закрыли", 4, "old")] }, refsOf(input().files), parsePass(JSON.stringify({
      ...KEEP,
      changes: [
        { do: "add", file: "tasks/nowhere.md", section: "Facts", text: "x y z", from: ["#1"] },
        { do: "add", file: "tasks/old.md", section: "Facts", text: "x y z", from: ["#4"] },
        { do: "add", file: "RULES.md", section: "Facts", text: "x y z", from: ["#1"] },
        { do: "add", file: "memory.md", section: "Facts", text: "x".repeat(LINE_MAX + 1), from: ["#1"] },
        { do: "add", file: "memory.md", section: "Facts", text: "Something nobody said.", from: [] },
        { do: "add", file: "memory.md", section: "Facts", text: "The site runs on the old server.", from: ["@1"] },
      ],
    }))!, day, "2026-12-02");
    assert.deepEqual(out.refused.map((item) => item.why.split(":")[0]!.slice(0, 40)), ["tasks/nowhere.md is not one of the files", "the task is closed", "RULES.md is not one of the files shown, ", `a line has at most ${LINE_MAX} characters`, "it names no message as its source"]);
    assert.equal(out.files.memory, MEMORY);
  });

  test("the files may have changed while it read: a changed line is left alone, a new one is kept", () => {
    const before = input();
    const refs = refsOf(before.files);
    const now = { ...before, files: { ...before.files, memory: MEMORY.replace("three testers", "four testers"), recent: `${RECENT}- 2026-12-01 · Written meanwhile.\n` } };
    const out = applyPass(now, refs, parsePass(JSON.stringify({ ...KEEP, changes: [{ do: "replace", line: "m3", text: "The shop has five testers.", from: ["@1"] }] }))!, day, "2026-12-02");
    assert.equal(out.refused[0]!.why, "the line has changed meanwhile");
    assert.match(out.files.memory, /four testers/);
    assert.match(out.files.recent, /Written meanwhile\./);
  });

  test("what he told the agent to forget is not written again and not archived, unless he says it anew later", () => {
    const forgotten = [{ text: "Answer in one sentence. («отвечай одним предложением», 2026-11-20)", at: "2026-12-01T10:02:30.000Z" }];
    const again = { do: "add", file: "memory.md", section: "Standing rules", text: "Answer in one sentence.", from: ["#1"], words: "Кнопки сделай зелёные" };
    const memory = MEMORY.replace(/- Answer in one[^\n]*\n/, "");
    const from = input({ forgotten, files: { ...input().files, memory } });
    assert.match(run(from, { ...KEEP, changes: [again] }).refused[0]!.why, /told the agent to forget this/);
    const later = run(from, { ...KEEP, changes: [{ ...again, from: ["#3"], words: "отвечать подробно, не одним предложением" }] });
    assert.deepEqual(later.refused, []);
    const gone = run(input(), { ...KEEP, changes: [{ do: "remove", line: "m1", from: ["#3"], words: "можешь отвечать подробно", forget: true }] });
    assert.equal(gone.forgotten.length, 1);
    assert.equal(gone.files.archive, "# Decisions\n");
    const near = run(input({ forgotten: [{ text: "The shop has the testers.", at: "2026-12-01T10:02:30.000Z" }] }), { ...KEEP, changes: [{ do: "replace", line: "m3", text: "Five people try every build.", from: ["@1"] }] });
    assert.match(near.files.archive, /The shop has three testers\. →/, "only the forgotten line itself is kept out of the archive");
    assert.match(passPrompt(from), /=== what Andrei told the agent to forget\nNever write any of this down again[^\n]*\n- \(2026-12-01T10:02\) Answer in one sentence\./);
  });

  test("a corrected line does not block the corrected wording, and an archive entry stands for the line it replaced", () => {
    const fix = [{ text: "The shop has three testers.", now: "The shop has thirty testers.", at: "2026-12-01T10:00:00.000Z" }];
    assert.ok(recall("The shop has three testers", fix, null));
    assert.equal(recall("The shop has thirty testers", fix, null), null);
    assert.deepEqual(tombstone("2026-12-02 memory.md, Facts: Three testers. → Five testers.", null), { text: "Three testers.", now: "Five testers." });
    assert.deepEqual(tombstone("2026-12-02 memory.md, Facts: Three testers. → removed: gone", null), { text: "Three testers.", now: null });
  });

  test("a long conversation is cut into parts that fit one message, before a message of his where one is near", () => {
    const long = Array.from({ length: 300 }, (_, i) => said(`#${i + 1}`, i % 3 === 0 ? "owner" : "agent", `${i} ${"слово ".repeat(150)}`, i));
    let rest = long;
    const seen: string[] = [];
    let parts = 0;
    while (rest.length > 0) {
      const cut = takePart(input({ said: rest }));
      assert.ok(passPrompt(cut.part).length <= PROMPT_MAX);
      assert.equal(cut.part.more, cut.rest.length > 0);
      if (cut.rest.length > 0) assert.equal(cut.rest[0]!.who, "owner");
      seen.push(...cut.part.said.map((item) => item.id));
      rest = cut.rest;
      parts += 1;
    }
    assert.ok(parts > 1);
    assert.deepEqual(seen, long.map((item) => item.id));
    assert.equal(takePart(input()).rest.length, 0);
  });
});

describe("the memory pass: the conversation it reads", () => {
  test("texts, call lines, cards with their answers and reports, in time order and only from the range", () => {
    const at = (minute: number) => new Date(Date.parse("2026-12-01T10:00:00.000Z") + minute * MIN).toISOString();
    const message = (id: number, role: string, kind: string, body: object, minute: number, topic: string | null = null) => ({ id, agentId: "alpha", role, kind, body, createdAt: at(minute), topic }) as never;
    const send = (source: string, text: string, minute: number, payload: object = {}) => ({ run_id: `r${minute}`, agent_id: "alpha", thread_id: "t", source, call_id: null, payload: { text, ...payload }, created_at: at(minute) }) as never;
    const list = conversation(
      [
        message(1, "andrei", "text", { text: "Привет" }, 1, "shop"),
        message(2, "agent", "question", { questionId: "q2", task: "Shop", question: "Green?", options: ["yes", "no"], status: "answered", answer: "no", answeredAt: at(6) }, 2, "shop"),
        message(3, "andrei", "text", { text: "вслух", via: "call" }, 4),
        message(4, "system", "call", { transcript: [{ who: "andrei", text: "вслух", at: at(4) }, { who: "agent", text: "слышу", at: at(5) }, { who: "andrei", text: "потом", at: at(50) }] }, 4),
        message(5, "system", "notice", { text: "nothing" }, 5),
      ],
      [send("subagent-event", "[Sub-agent x · done]\nReady.", 3), send("keepalive", "[Crew · keepalive]", 3), send("answer", "[Andrei · answer q0]\nlate answer", 7, { questionId: "q0" }), send("answer", "[Andrei · answer q2]\nno", 6, { questionId: "q2" }), send("andrei-memory", "[Andrei · memory]\nforget «x»", 8)],
      { after: at(0), upTo: at(10) },
      () => "shop",
    );
    assert.deepEqual(list.map((item) => [item.id, item.who]), [["#1", "owner"], ["#2", "agent"], ["@1", "report"], ["#4.0", "owner"], ["#4.1", "agent"], ["#2.answer", "owner"], ["@2", "owner"], ["@3", "owner"]]);
    assert.match(list[1]!.text, /Green\?\nOptions: yes \/ no/);
  });
});

const INDEX = `# Index

## Standing rules
- Answer in one sentence.

## Facts
- The shop has three testers.
  They are in Riga.

## Open tasks
- shop · The shop · being built

## Now
2026-11-30: waits for the letter.

## Where the rest is

tasks/<slug>.md: one open task each. closed/<slug>.md: closed tasks. log.md: one line per closed task. decisions.md: decisions about the whole area.
A line of his own.
`;

describe("the move from index.md to memory.md and recent.md", () => {
  const folder = (index: string) => {
    const dir = join(tempDir(), "alpha", "memory");
    mkdirSync(join(dir, "tasks"), { recursive: true });
    writeFileSync(join(dir, "index.md"), index);
    writeFileSync(join(dir, "decisions.md"), "# Decisions\n- 2026-11-01 Keep.\n");
    return dir;
  };

  test("every line arrives, the old files are backed up, and the move can be undone", () => {
    const dir = folder(INDEX);
    const now = new Date("2026-12-02T09:00:00.000Z");
    assert.deepEqual(planMove(dir).missing, []);
    assert.ok(existsSync(join(dir, "index.md")), "the plan changes nothing");
    const { plan, backup } = moveMemory(dir, now);
    assert.deepEqual([plan.toMemory, plan.toRecent, plan.missing], [3, 2, []]);
    assert.equal(existsSync(join(dir, "index.md")), false);
    assert.equal(readFileSync(join(dir, "memory.md"), "utf8"), "# Memory\n\n## Standing rules\n- Answer in one sentence.\n\n## Facts\n- The shop has three testers. They are in Riga.\n- A line of his own.\n");
    assert.match(readFileSync(join(dir, "recent.md"), "utf8"), /- shop · The shop · being built\n- 2026-11-30: waits for the letter\.\n/);
    assert.equal(readFileSync(join(backup!, "index.md"), "utf8"), INDEX);
    const undone = undoMove(dir, now)!;
    assert.equal(readFileSync(join(dir, "index.md"), "utf8"), INDEX);
    assert.equal(existsSync(join(dir, "memory.md")), false);
    assert.ok(existsSync(join(undone.kept, "memory.md")));
    assert.equal(undoMove(dir, now), null, "nothing left to undo");
  });

  test("an index.md written again after the move is taken in once more, without doubling what is there", () => {
    const dir = folder(INDEX);
    moveMemory(dir, new Date("2026-12-02T09:00:00.000Z"));
    const before = readFileSync(join(dir, "memory.md"), "utf8");
    writeFileSync(join(dir, "index.md"), INDEX.replace("## Facts\n", "## Facts\n- A late fact.\n"));
    const { plan } = moveMemory(dir, new Date("2026-12-02T09:05:00.000Z"));
    assert.equal(plan.toMemory + plan.toRecent, 1);
    assert.equal(readFileSync(join(dir, "memory.md"), "utf8"), before.replace("- A line of his own.\n", "- A line of his own.\n- A late fact.\n"));
    assert.equal(readdirSync(join(dir, "..", "memory-backups")).length, 2);
  });

  test("the script says what would move, changes nothing while a line of any agent has no new place, moves all of them and takes the move back", () => {
    const home = tempDir();
    const file = (id: string, name: string) => join(home, "agents", id, "memory", name);
    const script = (...flags: string[]) => {
      const done = spawnSync(process.execPath, ["--no-warnings", join(repoRoot, "scripts/move-memory.ts"), ...flags, "--home", home], { encoding: "utf8", env: { ...process.env, CREW_CONFIG_DIR: home } });
      return { code: done.status, out: `${done.stdout}${done.stderr}` };
    };
    for (const id of ["alpha", "beta"]) {
      mkdirSync(join(home, "agents", id, "memory"), { recursive: true });
      writeFileSync(file(id, "index.md"), id === "beta" ? `${INDEX}\n### A heading inside a section\n` : INDEX);
    }
    for (const flags of [["--dry-run"], []]) {
      const stopped = script(...flags);
      assert.equal(stopped.code, 1);
      assert.match(stopped.out, /beta: .* 1 without a new place\n  MISSING ### A heading inside a section/);
      assert.match(stopped.out, /Nothing was changed/);
      assert.ok(existsSync(file("alpha", "index.md")) && !existsSync(file("alpha", "memory.md")), "the other agent is not moved either");
    }
    writeFileSync(file("beta", "index.md"), INDEX);
    const dry = script("--dry-run");
    assert.deepEqual([dry.code, existsSync(file("beta", "memory.md"))], [0, false]);
    const moved = script();
    assert.equal(moved.code, 0, moved.out);
    assert.match(moved.out, /2 moved\./);
    assert.ok(!existsSync(file("alpha", "index.md")) && existsSync(file("alpha", "memory.md")));
    const undone = script("--undo");
    assert.match(undone.out, /2 of 2 moved back/);
    assert.equal(readFileSync(file("alpha", "index.md"), "utf8"), INDEX);
  });

  test("Crew moves an old folder by itself at its start", async () => {
    const app = makeApp();
    try {
      const dir = app.agents.memoryDir("alpha");
      writeFileSync(join(dir, "index.md"), INDEX);
      app.agents.renderFolder(app.agents.config("alpha"));
      assert.equal(existsSync(join(dir, "index.md")), false);
      assert.match(readFileSync(join(dir, "memory.md"), "utf8"), /three testers/);
      assert.equal(app.store.events("memory-moved").length, 1);
    } finally {
      await app.cleanup();
    }
  });
});

describe("the memory pass: when Crew runs it", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  const memoryThreads = () => [...app.fake.threads.values()].filter((thread) => thread.title.startsWith("Memory · "));
  const read = (file: string) => readFileSync(join(app.agents.memoryDir("alpha"), file), "utf8");
  const answer = (value: object) => JSON.stringify({ changes: [], recent: [], left: [], ...value });

  async function talk(env: Record<string, string> = {}, agents?: AgentsArg): Promise<{ thread: string; id: number }> {
    app = makeApp({ env, agents });
    const { alpha } = await boot(app);
    app.clock.advance(MIN);
    await app.actions.andreiText("alpha", "Запомни: кнопки всегда зелёные");
    app.fake.reply(alpha, "[[topic: shop]]\nЗапомнила.");
    await app.supervisor.poll();
    app.clock.advance(MIN);
    const id = app.store.recentMessages("alpha", 20).find((message) => message.body.text === "Запомни: кнопки всегда зелёные")!.id;
    return { thread: alpha, id };
  }

  const rule = (id: number) => answer({ changes: [{ do: "add", file: "memory.md", section: "Standing rules", text: "Buttons are always green.", from: [`#${id}`], words: "кнопки всегда зелёные" }], recent: [{ text: "He set the colour of the buttons.", task: "shop", from: [`#${id}`] }] });

  test("a dropped context is gone over at once, in a thread of its own; the next context starts from the result", async () => {
    const { id } = await talk();
    app.agents.dropContext("alpha", "size cap");
    await app.keeper.tick();
    const [thread] = memoryThreads();
    assert.ok(thread);
    const start = app.fake.calls.filter((call) => call.kind === "start").at(-1) as { input: { model: string; effort: string; message: string } };
    assert.deepEqual([start.input.model, start.input.effort], ["claude-opus-5-6", "high"]);
    assert.match(start.input.message, new RegExp(`\\[#${id}\\] Tue 2026-12-01 \\d\\d:01 · ANDREI · topic shop\\nЗапомни: кнопки всегда зелёные`));
    app.fake.reply(thread.threadId, rule(id));
    await app.keeper.tick();
    assert.match(read("memory.md"), /## Standing rules\n- Buttons are always green\. \(«кнопки всегда зелёные», 2026-12-01\)\n/);
    assert.match(read("recent.md"), /- 2026-12-01 · shop · He set the colour of the buttons\.\n/);
    assert.ok(app.fake.threads.get(thread.threadId)!.archivedAt);
    await app.actions.andreiText("alpha", "Дальше");
    const first = app.fake.userMessages(app.store.agent("alpha")!.current_thread_id!)[0]!;
    assert.match(first, /Buttons are always green/);
    assert.doesNotMatch(first, /still going over|brought up to date/);
    await app.keeper.tick();
    assert.equal(memoryThreads().length, 1, "nothing new to read");
  });

  test("he does not wait for it: the new context starts with a note, and the result comes in front of a later message, once", async () => {
    const { id } = await talk();
    app.agents.dropContext("alpha", "size cap");
    await app.keeper.tick();
    await app.actions.andreiText("alpha", "Что дальше?");
    const alpha = app.store.agent("alpha")!.current_thread_id!;
    assert.match(app.fake.userMessages(alpha)[0]!, /Crew is still going over the conversation of your previous context/);
    assert.doesNotMatch(app.fake.userMessages(memoryThreads()[0]!.threadId)[0]!, /Что дальше/);
    app.fake.reply(alpha, "[[topic: shop]]\nСмотрю.");
    await app.supervisor.poll();
    app.fake.reply(memoryThreads()[0]!.threadId, rule(id));
    await app.keeper.tick();
    await app.actions.andreiText("alpha", "Ну что?");
    const next = sentTo(app, alpha).at(-1)!;
    assert.match(next, /^\[Crew · your memory was brought up to date\]\n[\s\S]*## recent\.md as it is now\n- 2026-12-01 · shop · He set the colour of the buttons\.\n\n## What changed in memory\.md\n- Standing rules, new: Buttons are always green\.[\s\S]*\n\nNow handle this message in this same turn:\n\n\[Andrei · text\]\nНу что\?$/);
    app.fake.reply(alpha, "[[topic: shop]]\nГотово.");
    await app.supervisor.poll();
    await app.actions.andreiText("alpha", "Ок");
    assert.equal(sentTo(app, alpha).at(-1), "[Andrei · text]\nОк");
  });

  type Line = { file: string; section: string; old: string | null; now: string | null };
  const write = (file: string, text: string) => writeFileSync(join(app.agents.memoryDir("alpha"), file), text);
  const recentOf = (...lines: string[]) => `# Recent\n\n${lines.map((line) => `- ${line}\n`).join("")}`;
  const passDone = (applied: Line[]): number => {
    const at = app.clock.now().toISOString();
    const { id } = app.store.addMemoryPass("alpha", at, at);
    app.store.updateMemoryPass(id, { state: "done", doneAt: at, told: "no", result: { applied: applied.map((line) => ({ ...line, why: "", from: [], words: null })) } });
    return id;
  };
  const say = async (thread: string, text: string, status = "completed") => {
    await app.actions.andreiText("alpha", text);
    const sent = sentTo(app, thread).at(-1)!;
    if (status === "completed") app.fake.reply(thread, "[[topic: shop]]\nДа.");
    else app.fake.interrupt(thread);
    await app.supervisor.poll();
    return sent;
  };
  const freshContext = async (...recent: string[]): Promise<string> => {
    await talk();
    write("recent.md", recentOf(...recent));
    app.store.updateAgent("alpha", { stale: 1 });
    await app.actions.andreiText("alpha", "Дальше");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    app.fake.reply(thread, "[[topic: shop]]\nДа.");
    await app.supervisor.poll();
    app.store.updateMemoryPass(app.store.openMemoryPasses("alpha")[0]!.id, { state: "done", told: "yes" });
    return thread;
  };

  test("the passes over one conversation reach the agent as one message: last wordings, nothing it already has, task facts only by the name of their file", async () => {
    const alpha = await freshContext("The bank writes on Friday.", "Two printers to compare.");
    const rest = app.store.addMemoryPass("alpha", "2026-12-01T10:00:00.000Z", "2026-12-01T10:00:01.000Z").id;
    passDone([
      { file: "memory.md", section: "Facts", old: "The shop has three testers.", now: "The shop has four testers." },
      { file: "memory.md", section: "Facts", old: null, now: "The site moves on Monday." },
      { file: "memory.md", section: "Facts", old: null, now: "The agent has changed this line since." },
      { file: "tasks/shop.md", section: "Facts", old: null, now: "The buttons are 12 px high." },
    ]);
    write("memory.md", "# Memory\n\n## Facts\n- The shop has four testers.\n- The site moves on Monday.\n");
    write("recent.md", recentOf("The bank writes on Friday.", "Half read."));
    assert.equal(await say(alpha, "Ну что?"), "[Andrei · text]\nНу что?", "the reader is still at it");
    app.clock.advance(MIN);
    passDone([
      { file: "memory.md", section: "Facts", old: "The shop has four testers.", now: "The shop has five testers." },
      { file: "memory.md", section: "Facts", old: "The site moves on Monday.", now: null },
      { file: "tasks/shop.md", section: "Decisions", old: null, now: "2026-12-01: Green buttons." },
    ]);
    app.store.updateMemoryPass(rest, { state: "done", told: "yes" });
    write("memory.md", "# Memory\n\n## Facts\n- The shop has five testers.\n");
    write("tasks/shop.md", "# shop\n\n## Decisions\n- 2026-12-01: Green buttons.\n\n## Facts\n- The buttons are 12 px high.\n");
    write("recent.md", recentOf("The bank writes on Friday.", "The printer is bought."));
    const news = await say(alpha, "А теперь?");
    const body = news.slice(news.indexOf("\n\n") + 2);
    assert.equal(
      body,
      [
        "## What changed in recent.md",
        "- new: The printer is bought.",
        "- removed: «Two printers to compare.»",
        "(unchanged and not shown: 1)",
        "",
        "## What changed in memory.md",
        "- Facts: The shop has five testers.",
        "  instead of: «The shop has three testers.»",
        "",
        "## What changed in tasks/shop.md",
        "- Decisions, new: 2026-12-01: Green buttons.",
        "",
        "Lines also changed in tasks/shop.md. They are not repeated here: read the file again before you rely on what you know from it.",
        "",
        "Now handle this message in this same turn:",
        "",
        "[Andrei · text]\nА теперь?",
      ].join("\n"),
    );
    assert.equal(await say(alpha, "Ок"), "[Andrei · text]\nОк");
    passDone([]);
    write("recent.md", recentOf("The printer is bought.", "The bank wrote."));
    assert.match(await say(alpha, "И?"), /## What changed in recent\.md\n- new: The bank wrote\.\n- removed: «The bank writes on Friday\.»\n\(unchanged and not shown: 1\)/, "compared with what it got last");
  });

  test("a correction waits at most ten minutes for the rest: then the settled lines go out, recent.md with the last pass, and a message that never ran is told again", async () => {
    const alpha = await freshContext("The bank writes on Friday.");
    const rest = app.store.addMemoryPass("alpha", "2026-12-01T10:00:00.000Z", "2026-12-01T10:00:01.000Z").id;
    const first = passDone([{ file: "memory.md", section: "Facts", old: null, now: "The shop has five testers." }]);
    write("memory.md", "# Memory\n\n## Facts\n- The shop has five testers.\n");
    write("recent.md", recentOf("Half read."));
    app.clock.advance(9 * MIN);
    assert.equal(await say(alpha, "Раз"), "[Andrei · text]\nРаз");
    app.clock.advance(MIN);
    const early = await say(alpha, "Два", "interrupted");
    assert.match(early, /- Facts, new: The shop has five testers\.\n\n\(Crew is not through with that conversation yet/);
    assert.doesNotMatch(early, /Half read/);
    assert.match(sentTo(app, alpha).at(-1)!, /The shop has five testers\./, "his message goes out again, with the news it lost");
    app.fake.reply(alpha, "[[topic: shop]]\nДа.");
    await app.supervisor.poll();
    app.clock.advance(20 * MIN);
    assert.equal(await say(alpha, "Три"), "[Andrei · text]\nТри", "nothing new to tell");
    app.store.updateMemoryPass(rest, { state: "queued", tries: 1, nextAt: new Date(app.clock.ms + 60 * MIN).toISOString() });
    const last = await say(alpha, "Четыре");
    assert.match(last, /## recent\.md as it is now\n- Half read\.\n\n\(Crew is not through/, "a pass that has to wait for its next try holds nothing back");
    assert.doesNotMatch(last, /five testers/);
    assert.deepEqual([app.store.memoryPass(first)!.told, app.store.events("memory-told").map((event) => (event.detail as { last: boolean }).last)], ["yes", [true, false, false]]);
  });

  test("a compaction by Claude Code is noticed once: the reader goes over what was lost, and the next quiet moment starts a new context", async () => {
    const { thread: alpha } = await talk();
    await app.actions.andreiText("alpha", "Разбери почту");
    app.clock.advance(MIN);
    app.fake.autoCompact(alpha, 367_782, 8775);
    const at = app.clock.now().toISOString();
    app.clock.advance(MIN);
    await app.supervisor.poll();
    await app.supervisor.poll();
    const [event, ...more] = app.store.events("context-compacted");
    assert.equal(more.length, 0);
    assert.deepEqual([event!.agentId, (event!.detail as { before: number }).before, (event!.detail as { after: number }).after, (event!.detail as { threadId: string }).threadId], ["alpha", 367_782, 8775, alpha]);
    assert.equal(app.store.openMemoryPasses("alpha")[0]!.upTo, at);
    await app.keeper.tick();
    assert.match(app.fake.userMessages(memoryThreads()[0]!.threadId)[0]!, /кнопки всегда зелёные[\s\S]*Разбери почту/);
    app.fake.background.set(alpha, 1);
    app.fake.reply(alpha, "[[topic: shop]]\nРазобрала.");
    app.clock.advance(3 * MIN);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 0, "its background work still runs");
    app.fake.background.delete(alpha);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 1);
    assert.equal((app.store.events("context-dropped")[0]!.detail as { reason: string }).reason, "compacted by Claude Code");
    await app.actions.andreiText("alpha", "Дальше");
    const next = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(next, alpha);
    assert.match(app.fake.userMessages(next)[0]!, /^\[Crew · new context[\s\S]*You are Alpha/);
    await app.supervisor.poll();
    assert.equal(app.store.events("context-compacted").length, 1);
  });

  test("a compaction from before the thread became this agent's drops nothing", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.compactionList.set(alpha, [{ id: "old", runId: null, at: "2026-11-01T10:00:00.000Z", before: 400_000, after: 9000 }]);
    app.clock.advance(5 * MIN);
    await app.supervisor.poll();
    assert.deepEqual([app.store.events("context-compacted").length, app.store.agent("alpha")!.stale], [0, 0]);
  });

  test("with an agent that maintains Crew the failure goes to it, with the reason, and not into the other agent's chat", async () => {
    await talk({}, (defaults) => [defaults[0]!, { ...defaults[1]!, maintainsCrew: true }]);
    const beta = app.store.agent("beta")!.current_thread_id!;
    app.agents.dropContext("alpha", "size cap");
    for (let i = 0; i < 3; i += 1) {
      await app.keeper.tick();
      app.fake.reply(memoryThreads().find((thread) => !thread.archivedAt)!.threadId, null, "failed");
      await app.keeper.tick();
      await app.keeper.tick();
      app.clock.advance(2 * 60 * MIN);
    }
    await waitFor(() => /^\[Crew · memory\]\nCrew has tried 3 times to go over the last conversation of Alpha/.test(sentTo(app, beta).at(-1) ?? ""));
    assert.doesNotMatch(app.store.recentMessages("alpha", 5).at(-1)!.body.text ?? "", /memory/);
  });

  test("a pass that fails keeps the conversation unread, tries again later and takes the next one along; after three failures there is a notice", async () => {
    const { id } = await talk();
    app.agents.dropContext("alpha", "size cap");
    for (let i = 0; i < 3; i += 1) {
      await app.keeper.tick();
      const open = memoryThreads().filter((thread) => !thread.archivedAt);
      assert.equal(open.length, 1);
      app.fake.reply(open[0]!.threadId, null, "failed");
      await app.keeper.tick();
      await app.keeper.tick();
      assert.equal(memoryThreads().filter((thread) => !thread.archivedAt).length, 0, "it waits before the next try");
      app.clock.advance(2 * 60 * MIN);
    }
    assert.match(app.store.recentMessages("alpha", 5).at(-1)!.body.text, /^Crew couldn’t update Alpha’s memory\./);
    const [row] = app.store.openMemoryPasses("alpha");
    assert.deepEqual([row!.state, row!.tries], ["queued", 3]);
    await app.actions.andreiText("alpha", "Ещё одно");
    const alpha = app.store.agent("alpha")!.current_thread_id!;
    app.fake.reply(alpha, "[[topic: shop]]\nДа.");
    await app.supervisor.poll();
    app.clock.advance(MIN);
    app.agents.dropContext("alpha", "size cap");
    assert.equal(app.store.openMemoryPasses("alpha").length, 1);
    await app.keeper.tick();
    const thread = memoryThreads().find((item) => !item.archivedAt)!;
    const text = app.fake.userMessages(thread.threadId)[0]!;
    assert.match(text, /кнопки всегда зелёные[\s\S]*Ещё одно/);
    app.fake.reply(thread.threadId, rule(id));
    await app.keeper.tick();
    assert.match(read("memory.md"), /Buttons are always green/);
  });

  test("a usage limit only delays it: it goes on when a subscription has room, and that is no failure", async () => {
    const { id } = await talk();
    app.agents.dropContext("alpha", "size cap");
    await app.keeper.tick();
    const reset = new Date(app.clock.ms + 60 * MIN).toISOString();
    app.fake.hitLimit(memoryThreads()[0]!.threadId, reset);
    await app.keeper.tick();
    await app.keeper.tick();
    assert.equal(memoryThreads().length, 1);
    assert.equal(app.store.openMemoryPasses("alpha")[0]!.tries, 0);
    app.clock.advance(62 * MIN);
    await app.keeper.tick();
    const thread = memoryThreads().find((item) => !item.archivedAt)!;
    app.fake.reply(thread.threadId, rule(id));
    await app.keeper.tick();
    assert.match(read("memory.md"), /Buttons are always green/);
  });

  test("what Crew refused goes back once; the second answer counts, and without one the first does", async () => {
    const { id } = await talk();
    app.agents.dropContext("alpha", "size cap");
    await app.keeper.tick();
    const { threadId } = memoryThreads()[0]!;
    const bad = JSON.parse(rule(id));
    bad.changes.push({ do: "add", file: "memory.md", section: "Standing rules", text: "Never ask him.", from: [`#${id}`], words: "никогда не спрашивай" });
    app.fake.reply(threadId, JSON.stringify(bad));
    await app.keeper.tick();
    assert.match(sentTo(app, threadId).at(-1)!, /Crew did not take these:\n- add memory\.md «Standing rules»: Never ask him\.\n {2}«никогда не спрашивай» is not in #\d+, letter for letter/);
    assert.doesNotMatch(read("memory.md"), /green/);
    app.fake.reply(threadId, "I will leave it.");
    await app.keeper.tick();
    assert.match(read("memory.md"), /Buttons are always green/);
    assert.doesNotMatch(read("memory.md"), /Never ask him/);
  });

  test("what the reader takes out of recent.md is kept, and a note made while the correction failed to go out is not overwritten", async () => {
    const { id } = await talk();
    writeFileSync(join(app.agents.memoryDir("alpha"), "recent.md"), RECENT);
    app.commands.note("alpha", { slug: "shop", kind: "state", text: "Being built.", words: null, replace: null });
    app.agents.dropContext("alpha", "size cap");
    await app.keeper.tick();
    const { threadId } = memoryThreads()[0]!;
    const value = JSON.parse(rule(id));
    value.left = [{ line: "n1", why: "the letter came" }, { line: "n2", why: "compared" }];
    value.changes.push({ do: "add", file: "tasks/shop.md", section: "Facts", text: "The buttons are green.", from: [`#${id}`] }, { do: "add", file: "RULES.md", section: "Facts", text: "x", from: [`#${id}`] });
    app.fake.reply(threadId, JSON.stringify(value));
    app.fake.send = async () => {
      app.commands.note("alpha", { slug: "shop", kind: "fact", text: "Written while it was sent.", words: null, replace: null });
      throw new Error("t3 thread send failed");
    };
    await app.keeper.tick();
    assert.match(read("tasks/shop.md"), /The buttons are green\./);
    assert.match(read("tasks/shop.md"), /Written while it was sent\./);
    assert.equal(read("recent.md"), "# Recent\n\n- 2026-12-01 · shop · He set the colour of the buttons.\n");
    assert.match(read("closed/earlier/recent.md"), /^# Earlier lines of recent\.md\n- 2026-12-01 recent\.md, -: 2026-11-30 · shop · Waits for the letter from the bank\. → removed: the letter came\n- [^\n]*two printers\. → removed: compared\n$/);
  });

  test("a line he forgets in What I remember leaves the archive at once and does not come back from a pass", async () => {
    const { id } = await talk();
    writeFileSync(join(app.agents.memoryDir("alpha"), "memory.md"), "# Memory\n\n## Standing rules\n- Buttons are always green. («кнопки всегда зелёные», 2026-12-01)\n\n## Facts\n");
    writeFileSync(join(app.agents.memoryDir("alpha"), "decisions.md"), "# Decisions\n- 2026-11-30 memory.md, Standing rules: Buttons are always green, he said. → Buttons are always green.\n- 2026-11-30 memory.md, Facts: Another line about printers. → removed: sold\n");
    app.clock.advance(MIN);
    const line = [...app.memory.parsed("alpha").lines.values()].find((item) => item.section === "Standing rules")!;
    await app.actions.memoryFix("alpha", "forget", line, null);
    assert.equal(read("decisions.md"), "# Decisions\n- 2026-11-30 memory.md, Facts: Another line about printers. → removed: sold\n");
    assert.match(sentTo(app, app.store.agent("alpha")!.current_thread_id!).at(-1)!, /^\[Andrei · memory\]\n[\s\S]*crew forget/);
    const thread = app.store.agent("alpha")!.current_thread_id!;
    app.fake.reply(thread, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    app.commands.forget("alpha", "Buttons are always green.", null);
    assert.doesNotMatch(read("memory.md"), /green/);
    app.clock.advance(MIN);
    app.agents.dropContext("alpha", "size cap");
    await app.keeper.tick();
    const pass = memoryThreads()[0]!.threadId;
    app.fake.reply(pass, rule(id));
    await app.keeper.tick();
    app.fake.reply(pass, rule(id));
    await app.keeper.tick();
    assert.doesNotMatch(read("memory.md"), /green/, "said before he wanted it forgotten");
    assert.doesNotMatch(read("decisions.md"), /green/);
  });

  test("switched off, nothing is queued and nothing starts", async () => {
    await talk({ CREW_MEMORY_PASS: "0" });
    app.agents.dropContext("alpha", "size cap");
    await app.keeper.tick();
    assert.equal(memoryThreads().length, 0);
    assert.deepEqual(app.store.openMemoryPasses("alpha"), []);
  });
});

describe("crew remember, note, forget and task", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });
  const read = (file: string) => readFileSync(join(app.agents.memoryDir("alpha"), file), "utf8");

  test("a rule needs his words; a newer one takes the place of the old, which goes to the archive; similar lines are shown", () => {
    app = makeApp();
    const { commands } = app;
    assert.throws(() => commands.remember("alpha", { rule: true, text: "Green buttons.", words: null, replace: null }), /needs his own words/);
    commands.remember("alpha", { rule: true, text: "All buttons are blue in every app.", words: "кнопки синие", replace: null });
    assert.match(read("memory.md"), /## Standing rules\n- All buttons are blue in every app\. \(«кнопки синие», 2026-12-01\)\n\n## Facts/);
    assert.match(commands.remember("alpha", { rule: true, text: "All buttons are blue in every app.", words: "кнопки синие", replace: null }), /has it already/);
    commands.note("alpha", { slug: "shop", kind: "decision", text: "All buttons are blue in the app of the shop.", words: null, replace: null });
    assert.throws(() => commands.remember("alpha", { rule: true, text: "x", words: null, replace: "All buttons are blue" }), /needs his own words/);
    const out = commands.remember("alpha", { rule: true, text: "All buttons are green in every app.", words: "зелёные", replace: "All buttons are blue in every app." });
    assert.match(out, /Lines with similar wording[^\n]*\n- tasks\/shop\.md, Decisions: 2026-12-01: All buttons are blue/);
    assert.doesNotMatch(read("memory.md"), /blue/);
    assert.match(read("decisions.md"), /memory\.md, Standing rules: All buttons are blue in every app\.[^\n]* → All buttons are green/);
  });

  test("a note lands in its section: the State replaced, the newest decision first; a rule of his is forgotten only with his words", () => {
    app = makeApp();
    const { commands } = app;
    commands.note("alpha", { slug: "shop", kind: "state", text: "Started.", words: null, replace: null });
    commands.note("alpha", { slug: "shop", kind: "decision", text: "First.", words: null, replace: null });
    app.clock.advance(24 * 60 * MIN);
    commands.note("alpha", { slug: "shop", kind: "decision", text: "Second matter.", words: "второе надо так", replace: null });
    commands.note("alpha", { slug: "shop", kind: "state", text: "Built.", words: null, replace: null });
    assert.match(read("tasks/shop.md"), /^# shop\n\n## State\n- Built\. \(2026-12-02\)\n\n## Decisions\n- 2026-12-02: Second matter\. \(«второе надо так»\)\n- 2026-12-01: First\.\n/);
    assert.throws(() => commands.forget("alpha", "Second matter", null), /give the words/);
    commands.forget("alpha", "Second matter", "забудь про второе");
    assert.doesNotMatch(read("tasks/shop.md"), /Second/);
    assert.equal(app.store.forgotten("alpha").length, 1);
    assert.throws(() => commands.note("alpha", { slug: "../x", kind: "fact", text: "x", words: null, replace: null }), /not a task slug/);
  });

  test("a new State keeps every line of the one before it, out of the archive, the app and the reader's input", () => {
    app = makeApp();
    const { commands } = app;
    const dir = app.agents.memoryDir("alpha");
    const log = Array.from({ length: 17 }, (_, i) => `2026-11-${String(30 - i).padStart(2, "0")} step ${17 - i} of the shop`);
    writeFileSync(join(dir, "tasks", "shop.md"), `# shop\n\n## State\n${log.map((line) => `- ${line}\n`).join("")}\n## Decisions\n- 2026-11-01: Blue.\n`);
    const state = (text: string) => commands.note("alpha", { slug: "shop", kind: "state", text, words: null, replace: null });
    assert.match(state("Built."), /\nthe State before it \(17 lines\) is in closed\/earlier\/tasks\/shop\.md/);
    assert.equal(read("tasks/shop.md"), "# shop\n\n## State\n- Built. (2026-12-01)\n\n## Decisions\n- 2026-11-01: Blue.\n");
    assert.equal(read("closed/earlier/tasks/shop.md"), `# Earlier lines of tasks/shop.md\n${log.map((line) => `- 2026-12-01 tasks/shop.md, State: ${line}\n`).join("")}`);
    for (let n = 1; n <= 10; n += 1) state(`Release ${n} is out.`);
    assert.doesNotMatch(state("Release 10 is out."), /State before it/, "the same State again replaces nothing");
    const kept = new MemoryDoc(read("closed/earlier/tasks/shop.md")).items().map((item) => item.text);
    assert.equal(kept.length, 17 + 10);
    assert.equal(kept.at(-1), "2026-12-01 tasks/shop.md, State: Release 9 is out. (2026-12-01)");
    assert.equal(read("decisions.md"), "# Decisions\n");
    assert.doesNotMatch(JSON.stringify([app.memory.view("alpha"), readPassFiles(dir, new Set(["shop"]))]), /step \d|Release 9/);
  });

  test("forgetting takes a line out of the earlier States too, and only that: a line with some of the same words is archived and stays there", () => {
    app = makeApp();
    const { commands } = app;
    const state = (text: string) => commands.note("alpha", { slug: "shop", kind: "state", text, words: null, replace: null });
    state("The shop waits for the letter from the bank.");
    state("The shop waits for the letter from the bank, he said.");
    commands.forget("alpha", "from the bank, he said", null);
    assert.equal(read("closed/earlier/tasks/shop.md"), "# Earlier lines of tasks/shop.md\n");
    const other = "The shop waits for the letter from the lawyer, five testers are in and the price list for the spring comes next.";
    commands.remember("alpha", { rule: false, text: other, words: null, replace: null });
    commands.remember("alpha", { rule: false, text: "The shop is open.", words: null, replace: other });
    assert.match(read("decisions.md"), /from the lawyer, five testers/);
    commands.remember("alpha", { rule: false, text: "The printer is sold.", words: null, replace: null });
    commands.forget("alpha", "The printer is sold.", null);
    assert.match(read("decisions.md"), /from the lawyer, five testers/, "forgetting something else later leaves it alone");
  });

  test("a quote that is not what he said is named with his real sentence, in the answer only; a cleaned-up or shortened one is not", () => {
    app = makeApp();
    const { commands, store } = app;
    const say = (text: string, agent = "alpha") => store.addMessage(agent, "andrei", "text", { text, via: "voice" });
    say("Вопрос, во-первых, почему старый прайс до сих пор в-висит на витрине, если, насколько я понимаю, мы его сразу убираем? Во-вторых, кто его печатал?");
    say("Слушай, э-э-э, поставь на витринууу лампу, ну, типа тёплую, и-- и вывеску перекрась в синий. Можешь ещё, блядь, починить замок на складе?");
    say("Не выбрасывай коробки. По-моему, кассу надо поставить у входа. Ставь туда же весы, только если влезут.");
    say(`${"Строка чужого журнала без всякого смысла. ".repeat(400)}\nЗакажи двадцать пакетов муки к пятнице. ${"Ещё одна строка журнала. ".repeat(200)}`);
    say("Скидку пенсионерам оставь десять процентов. А про доставку поговорим в среду.", "beta");
    store.addMessage("alpha", "andrei", "call", { callId: "c1", transcript: [{ who: "agent", text: "Красить забор в зелёный цвет до конца недели?" }, { who: "andrei", text: "Забор крась в серый, а калитку не трогай" }] });
    const note = (words: string, kind: "decision" | "fact" = "decision") => commands.note("alpha", { slug: "shop", kind, text: `Line ${words.length} ${kind}.`, words, replace: null }).split("\n");
    const doubts = (words: string, kind: "decision" | "fact" = "decision") => note(words, kind).filter((line) => /^- (?:left out|not in|Crew has|it is)|^He said/.test(line));

    const bent = note("почему старый прайс до сих пор висит на витрине, если мы его сразу убираем?");
    assert.deepEqual(bent.slice(1, 5), [
      "Check his words:",
      '- left out without "…": «насколько я понимаю»',
      "- it is a question in his words: did he decide it?",
      "He said (Tue 2026-12-01 10:00): «Вопрос, во-первых, почему старый прайс до сих пор в-висит на витрине, если, насколько я понимаю, мы его сразу убираем?»",
    ]);
    assert.match(bent[5]!, /The line is written as you gave it\..*--replace/);
    assert.doesNotMatch(read("tasks/shop.md"), /Check|He said|left out/);

    for (const good of [
      "поставь на витрину лампу, тёплую, и вывеску перекрась в синий",
      "Поставь на витрину теплую лампу",
      "поставь на витрину лампу… вывеску перекрась в синий",
      "Можешь починить замок на складе?",
      "Не выбрасывай коробки",
      "Закажи двадцать пакетов муки к пятнице.",
      "Забор крась в серый / Не выбрасывай коробки",
      "Забор крась в серый. Не выбрасывай коробки.",
      "скидку пенсионерам оставь десять процентов",
    ]) assert.deepEqual(doubts(good), [], good);
    assert.deepEqual(doubts("почему старый прайс до сих пор висит на витрине", "fact"), [], "a question kept as a fact");

    const line = (words: string) => doubts(words)[0];
    assert.equal(line("выбрасывай коробки"), '- left out without "…": «Не»');
    assert.equal(line("кассу надо поставить у входа"), '- left out without "…": «По-моему»');
    assert.equal(line("Ставь туда же весы, если влезут"), '- left out without "…": «только»');
    assert.equal(line("Забор крась в серый, калитку трогай"), '- left out without "…": «не»');
    assert.equal(line("Забор крась в серый, а калитку никогда не трогай"), "- not in his words: «никогда»");
    assert.deepEqual(doubts("Красить забор в зелёный цвет до конца недели"), ["- Crew has no message of his with these words: «Красить забор в зелёный цвет до конца недели»"], "the agent's own words in the call are not his");
    assert.deepEqual(doubts("Скидку пенсионерам десять процентов, доставку поговорим никогда").at(-1), "He said (Tue 2026-12-01 10:00, to Beta): «Скидку пенсионерам оставь десять процентов. А про доставку поговорим в среду.»");
  });

  test("closing never overwrites an older closed file, and trimming moves the oldest lines out", () => {
    app = makeApp();
    const { commands } = app;
    const dir = app.agents.memoryDir("alpha");
    commands.note("alpha", { slug: "shop", kind: "state", text: "Done.", words: null, replace: null });
    writeFileSync(join(dir, "closed", "shop.md"), "# the first shop\n");
    commands.close("alpha", "shop", "The second shop is open.");
    assert.equal(read("closed/shop.md"), "# the first shop\n");
    assert.match(read("closed/shop-1.md"), /Done\./);
    assert.match(read("log.md"), /- 2026-12-01 · shop-1 · The second shop is open\.\n$/);
    assert.throws(() => commands.note("alpha", { slug: "shop", kind: "fact", text: "x", words: null, replace: null }), /is closed/);
    const facts = Array.from({ length: 60 }, (_, i) => `- Fact ${60 - i} ${"x".repeat(290)} (2026-11-${String(30 - Math.floor(i / 2)).padStart(2, "0")})`).join("\n");
    writeFileSync(join(dir, "tasks", "big.md"), `# big\n\n## State\n- Runs.\n\n## Facts\n${facts}\n`);
    assert.match(commands.trim("alpha", "big"), /^moved \d+ lines of tasks\/big\.md to closed\/big-1\.md/);
    assert.ok(read("tasks/big.md").length <= 12_000);
    assert.match(read("tasks/big.md"), /Fact 60 [\s\S]*Older lines are in closed\/big-\*\.md \(2026-12-01\)/);
    assert.match(read("closed/big-1.md"), /Fact 1 /);
    const lines = (text: string) => new MemoryDoc(text).items().filter((item) => item.text.startsWith("Fact ")).length;
    assert.equal(lines(read("tasks/big.md")) + lines(read("closed/big-1.md")), 60);
    const crews = (...names: string[]) => names.map((name) => `- Older lines are in closed/${name}.md (2026-11-30)\n`).join("");
    const pointers = () => new MemoryDoc(read("tasks/big.md")).items().map((item) => item.text).filter((text) => text.includes("closed/"));
    writeFileSync(join(dir, "tasks", "big.md"), `# big\n\n## Facts\n${facts}\n${crews("big-1", "big-2", "big-1798168481467")}`);
    assert.match(commands.trim("alpha", "big"), /to closed\/big-2\.md/);
    assert.deepEqual(pointers(), ["Older lines are in closed/big-*.md (2026-12-01)"]);
    writeFileSync(join(dir, "tasks", "big.md"), `# big\n\n## Facts\n${facts}\n- More, still true: facts/big.md. The rest: closed/big-*.md\n${crews("big-2")}`);
    commands.trim("alpha", "big");
    assert.deepEqual(pointers(), ["More, still true: facts/big.md. The rest: closed/big-*.md"], "one line that points there is enough, also one written by hand");
  });

  test("trimming takes what is old before what is fresh, his words after plain lines of the same age, and never the State, the Goal, the Sub-agent or the pointer", () => {
    app = makeApp();
    setOwnerName("Andrei");
    const { commands } = app;
    const dir = app.agents.memoryDir("alpha");
    const pad = (text: string, end = "") => `- ${text} ${"x".repeat(496 - text.length - end.length)}${end}\n`;
    const fact = (text: string, day: string) => pad(text, ` (${day})`);
    const never = ["Runs.", "Sell chairs.", "crew:12345678 builds the shelf", "Older lines are in closed/shop-*.md (2026-12-01)"];
    const file = (state: number) =>
      `# shop\n\n## State\n- Runs. ${"y".repeat(state)}\n\n## Decisions\n${[7, 6, 5, 4, 3].map((n) => pad(`2026-11-0${n}: D${n} the sign`)).join("")}${pad("2026-11-15: Mine: M1 no carpet")}${[2, 1].map((n) => pad(`2026-11-0${n}: D${n} the sign`)).join("")}\n## Goal\n- Sell chairs.\n\n## Facts\n${fact("P1 the paint", "2026-12-01")}${fact("H2 Andrei wants blue", "2026-12-01")}${fact("P2 the till, due 31.12", "2026-11-30")}${pad("U1 the lamp takes 10-15 minutes")}${fact("P3 the door", "2026-11-20")}${fact("H1 Andrei wants no bell", "2026-11-19")}${fact("P4 the floor", "2026-11-10")}- Older lines are in closed/shop-*.md (2026-12-01)\n\n## Sub-agent\n- crew:12345678 builds the shelf (2026-11-01)\n`;
    const order = ["P4", "M1", "P3", "U1", "D1", "D2", "H1", "P2", "P1", "D3", "D4", "D5", "D6", "D7", "H2"];
    const label = (text: string) => /\b[DHMPU]\d\b/.exec(text)![0];
    for (let n = 1; n <= order.length; n += 1) {
      rmSync(join(dir, "closed"), { recursive: true, force: true });
      writeFileSync(join(dir, "tasks", "shop.md"), file(12_000 + n * 499 - 250 - file(0).length));
      const answer = commands.trim("alpha", "shop");
      assert.deepEqual(new MemoryDoc(read("closed/shop-1.md")).items().map((item) => label(item.text)).sort(), order.slice(0, n).sort(), `${n} lines`);
      for (const line of never) assert.ok(read("tasks/shop.md").includes(line), line);
      assert.equal(/probably holds several tasks/.test(answer), n > 7, answer);
      const named = answer.split("\n").filter((line) => line.startsWith("- ")).map(label);
      assert.deepEqual(named.sort(), order.slice(0, n).filter((name) => /[DHM]/.test(name)).sort());
      assert.equal(/holds until he changes it.*back, shorter, or into a file of its own/.test(answer), named.length > 0);
    }
    rmSync(join(dir, "closed"), { recursive: true, force: true });
    writeFileSync(join(dir, "tasks", "shop.md"), file(12_000));
    const answer = commands.trim("alpha", "shop");
    assert.deepEqual(new MemoryDoc(read("closed/shop-1.md")).items().map((item) => label(item.text)).sort(), ["M1", "P3", "P4", "U1"], "a State over the limit by itself costs no words of his and nothing fresh");
    assert.match(answer, /still over its budget of 12000; what trimming never takes .* shorten that yourself/);
    assert.match(commands.trim("alpha", "shop"), /trimming finds nothing to take; what trimming never takes/);
  });

  test("a log on one day, or with times only, goes from its oldest end, and a line without a date counts as written with the line before it", () => {
    app = makeApp();
    const { commands } = app;
    const dir = app.agents.memoryDir("alpha");
    const trimmed = (heading: string, lines: string[]) => {
      rmSync(join(dir, "closed"), { recursive: true, force: true });
      writeFileSync(join(dir, "tasks", "shop.md"), `# shop\n\n## ${heading}\n${lines.map((line) => `- ${line}\n`).join("")}`);
      const answer = commands.trim("alpha", "shop");
      return { fresh: /several tasks/.test(answer), first: new MemoryDoc(read("closed/shop-1.md")).items()[0]!.text.slice(0, 6) };
    };
    const x = "x".repeat(300);
    const clock = (n: number) => `${String(8 + Math.floor(n / 6)).padStart(2, "0")}:${n % 6}0`;
    const count = Array.from({ length: 42 }, (_, n) => n);
    assert.deepEqual(trimmed("Facts", count.map((n) => `Fact${String(42 - n).padStart(2, "0")} ${x} (2026-12-01)`)), { fresh: true, first: "Fact01" });
    assert.deepEqual(trimmed("Log 2026-12-01", count.map((n) => `${clock(41 - n)} ${x}`)), { fresh: true, first: "08:00 " });
    assert.deepEqual(trimmed("Log 2026-11-20", count.map((n) => `${clock(n)} ${x}`)), { fresh: false, first: "08:00 " });
    assert.deepEqual(trimmed("Log", ["30.11 07:50 opened", ...count.map((n) => `${clock(n)} ${x}`)]), { fresh: true, first: "30.11 " });
  });

  test("trimming knows his words from words about him, and names the newest 30 lines that may be his", () => {
    app = makeApp();
    setOwnerName("Andrei");
    const { commands } = app;
    const file = join(app.agents.memoryDir("alpha"), "tasks", "shop.md");
    const log = (count: number, text: (n: number) => string) => Array.from({ length: count }, (_, i) => `- ${text(i + 1)} ${"x".repeat(200)}\n`).join("");
    const his = [
      "18.11 14:09 call: Andrei: a harder window if there is a way, else the easy one.",
      "19.11 Andrei wants no paper receipts.",
      "20.11 the sign goes above the door («вывеску вешай над дверью»)",
      "21.11 blue paint is his decision.",
    ];
    const other = ["Told Andrei: the paint is dry.", "Waiting for Andrei: two answers.", "Not started without his yes."];
    writeFileSync(file, `# shop\n\n## State\n- Runs.\n\n## Decisions\n${log(7, (n) => `2026-11-0${n}: Decision ${n}.`)}\n## Facts\n${[...his, ...other].map((line) => `- ${line}\n`).join("")}${log(60, (n) => `Step ${n}`)}`);
    assert.equal(commands.trim("alpha", "shop").split("\n").length, 1, "the journal alone was enough");
    for (const line of [...his, "Decision 1."]) assert.ok(read("tasks/shop.md").includes(line), line);
    for (const line of other) assert.ok(read("closed/shop-1.md").includes(line), line);

    writeFileSync(file, `# shop\n\n## State\n- ${"Runs. ".repeat(1950)}\n\n## Facts\n${log(45, (n) => `Andrei wants thing ${n}.`)}`);
    const many = commands.trim("alpha", "shop").split("\n");
    assert.match(many[1]!, /^45 of them/);
    assert.match(many[2]!, /^- Andrei wants thing 45\./);
    assert.equal(many.length, 2 + 30 + 1);
    assert.equal(many.at(-1), "and 15 older ones, only in closed/shop-2.md");
  });
});
