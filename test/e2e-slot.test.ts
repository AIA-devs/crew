import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { getPriority } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { holdSlot, lowerPriority, NICE, release, REPORT_EVERY_MS, SLOT_ENV, slotsMax, type SlotOptions, takeSlot, tryTake } from "./e2e/slot.ts";
import { tempDir } from "./helpers.ts";

const root = tempDir("crew-e2e-slots-");
after(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function options(pid: number, live: Set<number>, clock: { ms: number }, dir = join(root, `case-${(n += 1)}`)): SlotOptions {
  return { dir, max: 2, staleMs: 20 * 60_000, pid, cwd: `/worktree/${pid}`, now: () => clock.ms, alive: (p) => live.has(p) };
}

describe("e2e slots: Playwright runs take turns on the server, at a low priority", () => {
  test("with two slots two runs take them, a third waits and names them; a dead or overdue holder's slot is taken over; a run frees only its own slot", () => {
    const clock = { ms: Date.parse("2026-12-02T06:00:00Z") };
    const live = new Set([101, 102, 103, 104]);
    const first = options(101, live, clock);
    const dir = first.dir;
    const a = tryTake(first);
    const b = tryTake({ ...first, pid: 102, cwd: "/worktree/102" });
    assert.ok("path" in a && "path" in b);
    assert.notEqual(a.path, b.path);
    const waiting = tryTake({ ...first, pid: 103, cwd: "/worktree/103" });
    assert.deepEqual(waiting, { busy: [{ pid: 101, at: clock.ms, cwd: "/worktree/101" }, { pid: 102, at: clock.ms, cwd: "/worktree/102" }] });
    live.delete(101);
    const third = tryTake({ ...first, pid: 103, cwd: "/worktree/103" });
    assert.deepEqual(third, { path: a.path }, "the slot of a run that died is taken over");
    clock.ms += first.staleMs;
    const fourth = tryTake({ ...first, pid: 104, cwd: "/worktree/104" });
    assert.ok("path" in fourth, "a holder older than the stale limit no longer counts");
    release(fourth.path, 102);
    assert.ok(existsSync(fourth.path), "another run's slot is not freed");
    release(fourth.path, 104);
    assert.ok(!existsSync(fourth.path));
    assert.deepEqual(readdirSync(dir), ["slot-1"], "only the other run's slot is left, and no draft files");
  });

  test("a waiting run polls, reports the busy slots once a minute and goes on as soon as one frees up", async () => {
    const clock = { ms: Date.parse("2026-12-02T06:00:00Z") };
    const live = new Set([201, 202, 203]);
    const opts = options(203, live, clock);
    assert.ok("path" in tryTake({ ...opts, pid: 201, cwd: "/worktree/201" }));
    assert.ok("path" in tryTake({ ...opts, pid: 202, cwd: "/worktree/202" }));
    const lines: string[] = [];
    let naps = 0;
    const path = await takeSlot(opts, (line) => lines.push(line), async (ms) => {
      naps += 1;
      clock.ms += ms;
      if (clock.ms - Date.parse("2026-12-02T06:00:00Z") >= 2 * REPORT_EVERY_MS + 10_000) live.delete(202);
    });
    assert.equal(path, join(opts.dir, "slot-1"));
    assert.equal(lines.length, 3);
    assert.match(lines[0]!, /^e2e: all 2 e2e slots of this server are busy \(pid 201 since \d\d:\d\d:\d\d in \/worktree\/201; pid 202 since \d\d:\d\d:\d\d in \/worktree\/202\); waiting for one to free up\.$/);
    assert.ok(naps > 60);
  });

  test("the Playwright runner takes one slot and passes it on in CREW_E2E_SLOT, so its workers and a second load of the config take none", async () => {
    const dir = join(root, "runner");
    const saved = { slots: process.env.CREW_E2E_SLOTS, slot: process.env[SLOT_ENV] };
    process.env.CREW_E2E_SLOTS = dir;
    delete process.env[SLOT_ENV];
    try {
      await holdSlot(60_000);
      assert.equal(process.env[SLOT_ENV], join(dir, "slot-0"));
      await holdSlot(60_000);
      assert.deepEqual(readdirSync(dir), ["slot-0"]);
      release(join(dir, "slot-0"), process.pid);
      assert.deepEqual(readdirSync(dir), []);
    } finally {
      if (saved.slots === undefined) delete process.env.CREW_E2E_SLOTS;
      else process.env.CREW_E2E_SLOTS = saved.slots;
      if (saved.slot === undefined) delete process.env[SLOT_ENV];
      else process.env[SLOT_ENV] = saved.slot;
    }
  });

  test("one run at a time by default, a second waits for it; CREW_E2E_MAX sets another limit", async () => {
    assert.equal(slotsMax({}), 1);
    assert.equal(slotsMax({ CREW_E2E_MAX: "3" }), 3);
    assert.equal(slotsMax({ CREW_E2E_MAX: "0" }), 1);
    const clock = { ms: Date.parse("2026-12-24T12:00:00Z") };
    const live = new Set([301, 302]);
    const opts = { ...options(302, live, clock), max: slotsMax({}) };
    const first = tryTake({ ...opts, pid: 301, cwd: "/worktree/301" });
    assert.ok("path" in first);
    const lines: string[] = [];
    const path = await takeSlot(opts, (line) => lines.push(line), async () => release(first.path, 301));
    assert.equal(path, first.path);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /^e2e: the only e2e slot of this server is busy \(pid 301 since \d\d:\d\d:\d\d in \/worktree\/301\); waiting for one to free up\.$/);
  });

  test("a run lowers itself and what it starts to nice 10, keeps a higher nice value, and goes on where the priority cannot be changed", () => {
    const script = `
      import { execFileSync } from "node:child_process";
      import { getPriority } from "node:os";
      import { lowerPriority, threadIds } from ${JSON.stringify(new URL("./e2e/slot.ts", import.meta.url).href)};
      lowerPriority();
      const started = Number(execFileSync(process.execPath, ["-p", "os.getPriority()"], { encoding: "utf8" }));
      console.log(JSON.stringify([...threadIds().map((id) => getPriority(id)), started]));
    `;
    const run = (nice: number): number[] =>
      JSON.parse(execFileSync("nice", ["-n", String(nice), process.execPath, "--no-warnings", "--input-type=module", "-e", script], { encoding: "utf8" }));
    const own = getPriority();
    assert.deepEqual([...new Set(run(0))], [Math.max(own, NICE)], "every thread of the run and a process it starts");
    assert.deepEqual([...new Set(run(15))], [Math.min(own + 15, 19)]);
    let refused = 0;
    lowerPriority([process.pid], () => {
      refused += 1;
      throw new Error("EPERM");
    });
    assert.equal(refused, own < NICE ? 1 : 0);
  });
});
