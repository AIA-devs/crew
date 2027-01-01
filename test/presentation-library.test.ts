import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { UserError } from "../server/errors.ts";
import { Board } from "../server/presentation/drawing.ts";
import { VisualLibrary } from "../server/presentation/library.ts";
import { checkSvg } from "../server/sheet/svg.ts";
import { tempDir } from "./helpers.ts";

const DIAGRAM = {
  parts: [
    { shape: "node", x: 0, y: 0, w: 220, h: 100 },
    { shape: "arrow", x: 220, y: 50, w: 120, h: 0 },
    { shape: "decision", x: 340, y: 0, w: 180, h: 100, tone: "c2" },
  ],
};

describe("shared visual components", () => {
  test("layouts keep text local, use valid SVG and reject invalid positions", () => {
    const home = tempDir();
    const library = new VisualLibrary(home);
    const strip = library.render("strip", { items: [2, null, 8], at: 2, tag: "2 < 8" });
    const grid = library.render("grid", { nodes: { 1: "A & B", 3: "API" }, links: [[1, 3, "Read"]] });
    const table = library.render("table", { head: ["Item", "Qty"], rows: [["Pen", null]] });
    for (const svg of [strip, grid, table]) assert.deepEqual(checkSvg(svg), { ok: true });
    assert.match(strip, /2 &lt; 8/);
    assert.match(grid, /A &amp; B/);
    assert.match(table, />NULL<\/text>/);
    assert.throws(() => library.render("strip", { items: [2, null], at: 1 }), UserError);
    assert.throws(() => library.render("grid", { links: [[1, 10]] }), UserError);
    assert.throws(() => library.render("grid", { nodes: { 1: "A" }, note: [1, "B"] }), UserError);
    assert.throws(() => library.render("table", { head: ["A", "B"], rows: [[1]] }), UserError);
    assert.deepEqual(library.exportDefinitions(), []);
    assert.deepEqual(readdirSync(home), []);
  });

  test("built-ins draw one minimal shape plus an optional escaped label and leave no trace on disk", () => {
    const home = tempDir();
    const library = new VisualLibrary(home);
    assert.deepEqual(library.list().split("\n"), ["node", "decision", "arrow", "stack", "bar", "flow"]);
    for (const shape of library.list().split("\n")) {
      assert.match(library.render(shape), /^<(path|rect) [^>]+\/>$/);
      const svg = library.render(shape, { x: 100, y: 120, label: "A & <B>", tone: "c3" });
      assert.deepEqual(checkSvg(svg), { ok: true });
      assert.match(svg, /A &amp; &lt;B&gt;/);
      assert.match(svg, /^<g class="c3">/);
    }
    assert.match(library.render("arrow", { x: 400, y: 300, w: -300, h: -100 }), /M400 300l-300 -100/);
    assert.match(library.render("flow", { w: 0, h: 200 }), /arrow flow/);
    assert.deepEqual(readdirSync(home), []);
  });

  test("save once during a call, place on another board after restart and import in a separate home without sharing labels", () => {
    const home = tempDir();
    const first = new VisualLibrary(home);
    const second = new VisualLibrary(home);
    assert.equal(second.list("node decision"), "");
    const key = first.save(DIAGRAM);
    assert.equal(second.list("decision NODE"), `${key} node arrow decision`);
    assert.equal(first.list(key), `${key} node arrow decision`);
    const original = first.render(key, { x: 80, y: 100, labels: ["Alpha only", "", "Pass?"] });
    const board = new Board("Private title");
    board.draw({ op: "add", svg: original, as: "secret" });
    assert.match(board.sheet.layers[0]!.svg, /Alpha only/);
    const copy = second.render(key, { x: 30, y: 60, scale: 2, tone: "c1", labels: ["Beta", "", "OK?"] });
    assert.match(copy, /x="30" y="60" width="440" height="200"/);
    assert.match(copy, /M470 160l240 0/);
    assert.match(copy, /Beta/);
    assert.doesNotMatch(copy, /Alpha|Pass|c2/);
    const file = join(home, "visual-library.json");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const saved = readFileSync(file, "utf8");
    assert.doesNotMatch(saved, /Alpha|Pass|Private|secret|Beta|OK|labels|title/);
    const peer = new VisualLibrary(tempDir());
    const exported = second.exportDefinitions();
    assert.equal(exported.length, 1);
    assert.equal(JSON.stringify(exported), saved);
    assert.equal(peer.save(exported[0]), key);
    assert.equal(peer.render(key), new VisualLibrary(home).render(key));
    assert.deepEqual(peer.exportDefinitions(), exported);
    (exported[0] as typeof DIAGRAM).parts[0]!.shape = "changed";
    assert.doesNotMatch(JSON.stringify(second.exportDefinitions()), /changed/);
    assert.doesNotMatch(peer.render(key), /text/);
    assert.equal(new VisualLibrary(home).save({ parts: DIAGRAM.parts.map((p) => ({ tone: "ink", ...p })) }), key);
    assert.equal(first.exportDefinitions().length, 1);
  });

  test("templates admit only known shape tokens, theme colors and bounded integer geometry", () => {
    const home = tempDir();
    const library = new VisualLibrary(home);
    const rejected = [
      null, [], {}, { parts: [] }, { parts: Array(13).fill({ shape: "bar" }) }, { ...DIAGRAM, name: "private" },
      ...["label", "labels", "id", "class", "text", "style", "title", "svg", "url", "href", "description", "agent"].map((key) => ({ parts: [{ shape: "node", [key]: "private" }] })),
      ...[{ shape: "constructor" }, { shape: "__proto__" }, { shape: "private" }, { tone: "url(#private)" }, { x: "12" }, { x: NaN }, { h: Infinity }, { x: -1 }, { y: 730 }, { w: 0 }, { h: 1.5 }, { shape: "arrow", w: 0, h: 0 }, { shape: "flow", w: -20 }].map((p) => ({ parts: [{ shape: "node", ...p }] })),
    ];
    for (const bad of rejected) assert.throws(() => library.save(bad), UserError);
    assert.deepEqual(readdirSync(home), []);
    const key = library.save(DIAGRAM);
    for (const bad of [
      { label: "x".repeat(37) }, { label: "x\u0000" }, { label: 1 }, { labels: ["a", "b", "c", "d"] },
      { label: "a", labels: ["b"] }, { labels: [{ shape: "bar" }] }, { scale: 5 }, { scale: 0 }, { scale: NaN }, { scale: "2" }, { tone: "css" }, { x: 700 }, { width: 20 }, { w: 10 },
    ]) assert.throws(() => library.render(key, bad), UserError);
    assert.match(library.render(key, { label: "</text><script/>" }), /&lt;\/text&gt;&lt;script\/&gt;/);
    assert.throws(() => library.render("__proto__"), UserError);
    assert.throws(() => library.render("v-unknown"), UserError);
  });

  test("revalidates persisted data, rejecting corrupt, oversized or linked files without relaying their content", () => {
    const home = tempDir();
    const library = new VisualLibrary(home);
    const file = join(home, "visual-library.json");
    for (const data of ["private", "{}", JSON.stringify([{ ...DIAGRAM, id: "private" }]), JSON.stringify(Array(129).fill(DIAGRAM)), "[]".padEnd(128 * 1024 + 1)]) {
      writeFileSync(file, data);
      assert.throws(() => library.exportDefinitions(), (error) => error instanceof UserError && !error.message.includes("private"));
      assert.throws(() => library.save(DIAGRAM), UserError);
      assert.equal(readFileSync(file, "utf8"), data);
    }
    const another = tempDir();
    symlinkSync(file, join(another, "visual-library.json"));
    assert.throws(() => new VisualLibrary(another).exportDefinitions(), UserError);
  });

  test("peer imports validate the whole batch before saving and return stable keys in order", () => {
    const home = tempDir();
    const file = join(home, "visual-library.json");
    const library = new VisualLibrary(home);
    const peer = new VisualLibrary(tempDir());
    const second = { parts: [{ shape: "flow", w: 340, tone: "c2" }] };
    const expected = [peer.save(DIAGRAM), peer.save(second)];
    for (const bad of [null, {}, Array(129).fill(DIAGRAM), [DIAGRAM, { ...second, label: "private" }]]) {
      assert.throws(() => library.importDefinitions(bad), UserError);
      assert.deepEqual(readdirSync(home), []);
    }
    assert.deepEqual(library.importDefinitions([]), []);
    assert.deepEqual(library.importDefinitions(peer.exportDefinitions()), expected);
    const saved = statSync(file);
    assert.deepEqual(library.importDefinitions([second, DIAGRAM, second]), [expected[1], expected[0], expected[1]]);
    assert.equal(statSync(file).ino, saved.ino);
    assert.deepEqual(new VisualLibrary(home).exportDefinitions(), peer.exportDefinitions());
    const tooMany = Array.from({ length: 127 }, (_, i) => ({ parts: [{ shape: "node", w: i + 1 }] }));
    assert.throws(() => library.importDefinitions(tooMany), /full/);
    assert.equal(statSync(file).ino, saved.ino);
    assert.deepEqual(library.exportDefinitions(), peer.exportDefinitions());
  });

  test("enforces capacity without evicting existing objects and still deduplicates at capacity", () => {
    const home = tempDir();
    const library = new VisualLibrary(home);
    const object = (w: number) => ({ parts: [{ shape: "node", w }] });
    writeFileSync(join(home, "visual-library.json"), JSON.stringify(Array.from({ length: 128 }, (_, i) => object(i + 1))));
    assert.throws(() => library.save(object(129)), /full/);
    assert.equal(library.save(object(30)), new VisualLibrary(tempDir()).save(object(30)));
    assert.equal(library.exportDefinitions().length, 128);
  });

  test("measures cold save and placement versus repeat placement", (t) => {
    const home = tempDir();
    const start = performance.now();
    const library = new VisualLibrary(home);
    const key = library.save(DIAGRAM);
    const svg = library.render(key, { labels: ["A", "", "B"] });
    const first = performance.now() - start;
    const runs: number[] = [];
    for (let i = 0; i < 500; i++) {
      const now = performance.now();
      const again = library.render(key, { labels: ["A", "", "B"] });
      runs.push(performance.now() - now);
      assert.equal(again, svg);
    }
    runs.sort((a, b) => a - b);
    t.diagnostic(`Visual library local time in ms, cold save + render ${first.toFixed(3)}, 500 warm renders median ${runs[249]!.toFixed(3)}, p95 ${runs[474]!.toFixed(3)}`);
  });
});
