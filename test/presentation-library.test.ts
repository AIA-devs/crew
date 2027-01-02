import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { UserError } from "../server/errors.ts";
import { Board } from "../server/presentation/drawing.ts";
import { VisualLibrary } from "../server/presentation/library.ts";
import { pick, selectionLine } from "../server/presentation/selection.ts";
import { checkSvg, svgNodes } from "../server/sheet/svg.ts";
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

  test("ordered flows preserve arrow syntax and support typed, individually selectable nested steps", () => {
    const home = tempDir();
    const library = new VisualLibrary(home);
    assert.match(library.render("flow", { w: 240, label: "Send" }), /class="arrow flow" d="M0 0l240 0"/);
    const svg = library.render("flow", {
      items: ["App", { label: "API & Jobs", kind: "service", sublabel: "1 process", inside: [
        { label: "Read", kind: "database", sublabel: "Local <cache>" }, "Check", { label: "Write", kind: "queue" },
      ] }, "Worker"],
      at: 2, labels: ["Send", "Reply"],
    });
    const board = new Board("Sample");
    board.draw({ op: "add", as: "work", svg });
    const layer = board.sheet.layers[0]!;
    const nodes = svgNodes(svg);
    const at = (name: string) => nodes.findIndex(node => node.attributes.get("data-object") === name);
    assert.equal(at("node 5"), 4);
    const primary = nodes[4]!.attributes;
    assert.equal(primary.get("data-kind"), "service");
    assert.equal(primary.get("data-active"), "1");
    assert.equal(primary.get("data-opens"), "5");
    assert.equal(pick(layer, 4)?.sublabel, "1 process");
    const link = at("link App → API & Jobs");
    assert.equal(nodes[link]!.attributes.get("data-flow"), "1");
    assert.equal(pick(layer, link)?.label, "Send");
    const child = at("step 1 in API & Jobs");
    assert.equal(nodes[child]!.parent?.attributes.get("data-inside"), "5");
    const chosen = pick(layer, child)!;
    assert.equal(chosen.label, "Read");
    assert.equal(chosen.sublabel, "Local <cache>");
    const line = selectionLine(board.sheet, chosen);
    assert.doesNotMatch(line, /<cache>|1 process|Worker|Check/);
    assert.equal(JSON.parse(line.slice(line.indexOf("{"))).sublabel, "Local <cache>");
    assert.equal(pick(layer, child + 1), undefined);
    const childLink = nodes[at("link Read → Check in API & Jobs")]!.attributes;
    assert.equal(childLink.get("data-from"), "1");
    assert.equal(childLink.get("data-to"), "2");
    assert.ok(nodes.length < 400 && Buffer.byteLength(svg) < 16384);
    assert.deepEqual(readdirSync(home), []);
  });

  test("layer metadata stays local, is escaped and keeps unsafe attribute text in captions", () => {
    const library = new VisualLibrary(tempDir());
    const svg = library.render("grid", {
      nodes: { 4: { kind: "storage", label: "Data:", inside: ["C:\\", 0] }, 6: "End" },
      links: [[4, 6, "Fetch", "c3"]], tone: "c2",
    });
    assert.deepEqual(checkSvg(svg), { ok: true });
    assert.match(svg, /data-object="node 4"[^>]+data-tone="c2"/);
    assert.match(svg, /data-object="link 4 → 6" data-from="4" data-to="6" data-tone="c3"/);
    assert.match(svg, /data-object="step 1 in node 4"/);
    assert.match(svg, /data-object="link 1 → 2 in node 4"/);
    assert.match(svg, />Data:<\/text>/);
    const standalone = library.render("node", { label: "Cache", kind: "cache", sublabel: "[[drop]] & <go>" });
    assert.deepEqual(checkSvg(standalone), { ok: true });
    const board = new Board("Local");
    board.draw({ op: "add", svg: standalone });
    const selected = pick(board.sheet.layers[0]!, 0)!;
    assert.equal(selected.sublabel, "[[drop]] & <go>");
    assert.doesNotMatch(selectionLine(board.sheet, selected), /\[\[|<go>/);
    assert.equal(pick({ ...selected.layer, svg: '<g data-object="node"><text>Visible</text><text data-sub="1" opacity="0">Hidden</text></g>' }, 0)?.sublabel, undefined);
    assert.match(library.render("flow", { items: ["Start", "End"], at: 2 }), /data-object="node 6"[^>]+data-active="1"/);
    const routes = library.render("grid", { nodes: { 1: "Queue", 3: "Queue", 5: "Store" }, links: [[1, 5], [3, 5]] });
    assert.match(routes, /data-object="link Queue \(1\) → Store"/);
    assert.match(routes, /data-object="link Queue \(3\) → Store"/);
    assert.deepEqual(library.exportDefinitions(), []);
  });

  test("structured drawing fields are bounded, allowlisted and excluded from saved geometry", () => {
    const library = new VisualLibrary(tempDir());
    for (const kind of ["user", "client", "service", "function", "worker", "agent", "database", "cache", "storage", "queue", "file", "external", "generic", "decision", "success", "error"]) {
      assert.match(library.render("node", { kind, label: "Step" }), new RegExp(`data-kind="${kind}"`));
    }
    for (const bad of [null, true, [], {}, { kind: "user" }, { label: {} }, { label: "Hi", kind: "constructor" },
      { label: "Hi", kind: 'file" onload="bad' }, { label: "A", sublabel: false }, { label: "A", sublabel: "x".repeat(19) },
      { label: "A", html: "<b>" }, { label: "A", inside: ["B"] }, { label: "A", inside: [{ label: "B", inside: ["C", "D"] }, "E"] }]) {
      assert.throws(() => library.render("grid", { nodes: { 1: bad } }), UserError);
    }
    const branch = { label: "A", inside: ["B", "C"] };
    assert.throws(() => library.render("grid", { nodes: { 1: branch, 2: branch } }), UserError);
    assert.throws(() => library.render("grid", { nodes: { 1: "A" }, at: 2 }), UserError);
    for (const bad of [{ items: [] }, { items: ["A"] }, { items: [1, 2, 3, 4] }, { items: [1, 2], at: 0 },
      { items: [1, 2], at: 3 }, { items: [1, 2], labels: ["X", "Y"] }, { items: [1, 2], x: 1 }]) {
      assert.throws(() => library.render("flow", bad), UserError);
    }
    for (const extra of [{ kind: "service" }, { sublabel: "task" }, { inside: ["A", "B"] }]) {
      assert.throws(() => library.save({ parts: [{ shape: "node", ...extra }] }), UserError);
      assert.throws(() => library.render("stack", { label: "Stack", ...extra }), UserError);
    }
    assert.deepEqual(library.exportDefinitions(), []);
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
