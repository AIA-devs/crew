import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { newestFirst, TASK_CHARS, taskExcerpt, TASKS_CHARS, TASKS_MAX, taskSection } from "../server/taskState.ts";
import { tempDir } from "./helpers.ts";

const decision = (day: number, text = "x".repeat(300)) => `- 2026-12-${String(day).padStart(2, "0")} 10:00 decision ${day}: ${text}`;
const days = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + (to > from ? i : -i));

function memory(files: Record<string, string>): string {
  const dir = tempDir();
  for (const folder of ["tasks", "closed"]) mkdirSync(join(dir, folder));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe("the task's file in a new context", () => {
  test("a file that fits comes whole, from tasks/ before closed/; general, an unknown task and a path are left out", () => {
    const dir = memory({ "tasks/a.md": "# A\n\n## State\nBuilding.\n\n## Decisions\n- 2026-12-01 10:00 blue\n", "closed/a.md": "old", "closed/b.md": "## State\nDone.\n", "tasks/general.md": "no" });
    assert.deepEqual(taskSection(dir, ["general", "none", "../a", "a", "a", "b"]), ["### tasks/a.md (the whole file)\n#### A\n\n#### State\nBuilding.\n\n#### Decisions\n- 2026-12-01 10:00 blue", "### closed/b.md (the whole file)\n#### State\nDone."]);
  });

  test("the order of the decisions is read from their dates, over the turn of a year too", () => {
    assert.equal(newestFirst([decision(20), decision(19), decision(1)]), true);
    assert.equal(newestFirst([decision(1), decision(19), decision(20)]), false);
    assert.equal(newestFirst(["- 2026-12-30 a", "- 2027-01-02 b"]), false);
    assert.equal(newestFirst(["- 2027-01-02 b", "- 2026-12-30 a"]), true);
    assert.equal(newestFirst(["- 21.12 b", "- 20.12 a"]), true);
    assert.equal(newestFirst(["- no date", "- none here"]), false);
  });

  test("a long file gives its State and its newest decisions, whichever end they stand at, and says that it is cut", () => {
    for (const list of [days(28, 1), days(1, 28)]) {
      const text = `# T\n\n## Goal\n${"goal ".repeat(400)}\n\n## State\nWaits for his word.\n\n## Decisions\n${list.map((day) => decision(day)).join("\n")}`;
      const out = taskExcerpt({ slug: "t", file: "tasks/t.md", text }, 3000);
      assert.ok(out.length < 3300, String(out.length));
      assert.match(out, /^### tasks\/t\.md \(\d+ lines, cut: its State, its newest Decisions; read the file for the rest\)\n#### State\nWaits for his word\.\n#### Decisions\n/);
      assert.ok(out.includes("decision 28:") && out.includes("decision 25:"), out);
      assert.equal(out.includes("decision 1:"), false);
      assert.match(out, /\(\d+ older lines are only in the file\)/);
      assert.equal(out.includes("goal goal"), false);
    }
  });

  test("what was appended under a last heading of its own comes too", () => {
    const text = `## State\nBuilding.\n\n## Decisions\n${days(1, 28).map((day) => decision(day)).join("\n")}\n\n## Sub-agent\n${"old line\n".repeat(300)}He said on the 28th: stop the import.`;
    const out = taskExcerpt({ slug: "t", file: "tasks/t.md", text }, 4000);
    assert.match(out, /and its last lines; read the file for the rest/);
    assert.ok(out.endsWith("He said on the 28th: stop the import."), out.slice(-200));
  });

  test("at most three tasks, which share the room", () => {
    const long = `## State\n${"state ".repeat(3000)}\n\n## Decisions\n${days(1, 28).map((day) => decision(day)).join("\n")}`;
    const dir = memory(Object.fromEntries(["a", "b", "c", "d"].map((slug) => [`tasks/${slug}.md`, long])));
    const one = taskSection(dir, ["a"]);
    const all = taskSection(dir, ["a", "b", "c", "d"]);
    assert.equal(all.length, TASKS_MAX);
    assert.ok(one[0]!.length > TASK_CHARS * 0.8 && one[0]!.length < TASK_CHARS + 300, String(one[0]!.length));
    assert.ok(all.join("\n").length < TASKS_CHARS + 900, String(all.join("\n").length));
  });
});
