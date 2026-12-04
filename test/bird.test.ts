import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { BIRD_CSS, BIRD_VERSION, LOOK_COLORS, LOOK_CRESTS, LOOK_SHAPES, type Look, birdSvg, lookFromKey, lookKey, parseLook, randomLook } from "../web/src/brand/bird.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const DRAWN: Record<string, string> = {
  heartbit: "round-pink-heart",
  recapp: "tri-teal-antenna",
  rvn: "tri-blue-sail",
  yourproblemsuka: "round-green-bubble",
  "claude-workers": "tri-violet-gear",
  chats: "round-orange-sprout",
};

function render(svg: string, width: number): { width: number; height: number; pixels: Buffer } {
  const image = new Resvg(svg, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: false } }).render();
  return { width: image.width, height: image.height, pixels: Buffer.from(image.pixels) };
}

function maxDifference(a: Buffer, b: Buffer): { max: number; count: number } {
  assert.equal(a.length, b.length);
  let max = 0;
  let count = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    if (d > 0) count += 1;
    if (d > max) max = d;
  }
  return { max, count };
}

for (const [id, key] of Object.entries(DRAWN)) {
  test(`the look ${key} draws the same pixels as ${id}'s bundled avatar and figure`, () => {
    const look = lookFromKey(key);
    assert.ok(look);
    for (const [file, figure, width] of [[`${id}-avatar.svg`, "avatar", 288], [`${id}.svg`, "full", 512]] as const) {
      const source = readFileSync(join(ROOT, "web/src/brand/art", file), "utf8");
      for (const css of [true, false]) {
        const drawn = render(css ? source : source.replace(/<style>[\s\S]*?<\/style>\n?/, ""), width);
        const made = render(birdSvg(look, { figure, css }), width);
        assert.equal(made.width, drawn.width);
        assert.equal(made.height, drawn.height);
        const diff = maxDifference(made.pixels, drawn.pixels);
        assert.deepEqual(diff, { max: 0, count: 0 }, `${file} (css ${css}): ${diff.count} channel values differ, by up to ${diff.max}`);
      }
    }
  });
}

test("the generated bird keeps the drawn agents' structure, classes and states", () => {
  const svg = birdSvg({ shape: "tri", color: "teal", crest: "antenna" }, { figure: "avatar", css: true, uid: "-x", state: "speaking", label: "Rec" });
  for (const part of ['class="crew mx"', 'data-shape="tri"', 'data-crest="antenna"', 'data-state="speaking"', 'class="fig"', 'class="pose"', 'class="loop"', 'class="crest"', 'class="rec"', 'class="eye"', 'class="pupil"', 'class="jaw"', 'class="thinkdots"', 'aria-label="Rec"', 'id="bd-tri-teal-antenna-x-c"', "<style><![CDATA["]) {
    assert.ok(svg.includes(part), part);
  }
  assert.ok(!svg.includes("data-agent"));
  const plain = birdSvg({ shape: "round", color: "brown", crest: "tuft" }, { figure: "full" });
  assert.ok(!plain.includes("<style>"));
  assert.ok(plain.includes('class="feet"'));
  assert.ok(plain.includes('viewBox="-8 -8 136 136"'));
  assert.ok(plain.includes("#B7794A"));
});

test("BIRD_CSS keys crest motion by the crest, not by the agent", () => {
  assert.ok(!BIRD_CSS.includes("data-agent"));
  assert.match(BIRD_CSS, /\.mx\[data-crest=heart\] \.crest\{animation:mx-beat/);
  assert.match(BIRD_CSS, /\.mx\[data-crest=antenna\] \.rec\{[^}]*animation:mx-rec/);
  assert.match(BIRD_CSS, /\.mx\[data-crest=sail\] \.crest\{animation:mx-sway 4\.6s/);
  assert.match(BIRD_CSS, /\.mx\[data-crest=sprout\] \.crest\{animation:mx-sway 5\.2s/);
  assert.match(BIRD_CSS, /\.mx\[data-crest=fan\] \.crest\{animation:mx-fan/);
  assert.match(BIRD_CSS, /\.mx\[data-state=speaking\] \.rec\{animation-duration:\.9s\}/);
  for (const still of ["bubble", "gear", "tuft"]) assert.ok(!BIRD_CSS.includes(`data-crest=${still}`));
});

test("the catalogue, keys and parsing", () => {
  assert.equal(typeof BIRD_VERSION, "number");
  assert.deepEqual(LOOK_SHAPES.map((s) => s.id), ["round", "tri"]);
  assert.deepEqual(LOOK_COLORS.map((c) => c.label), ["Pink", "Orange", "Brown", "Green", "Teal", "Blue", "Indigo", "Violet"]);
  assert.deepEqual(LOOK_CRESTS.map((c) => c.id), ["heart", "antenna", "sail", "fan", "sprout", "bubble", "gear", "tuft"]);
  assert.deepEqual(parseLook({ shape: "tri", color: "blue", crest: "sail" }), { shape: "tri", color: "blue", crest: "sail" });
  assert.deepEqual(parseLook({ shape: "tri", color: "blue", crest: "sail", extra: 1 }), { shape: "tri", color: "blue", crest: "sail" });
  for (const bad of [null, undefined, "tri-blue-sail", [], {}, { shape: "square", color: "blue", crest: "sail" }, { shape: "tri", color: "red", crest: "sail" }, { shape: "tri", color: "blue", crest: "horn" }, { shape: 1, color: "blue", crest: "sail" }]) {
    assert.equal(parseLook(bad), null, JSON.stringify(bad));
  }
  assert.equal(lookKey({ shape: "round", color: "indigo", crest: "fan" }), "round-indigo-fan");
  assert.deepEqual(lookFromKey("round-indigo-fan"), { shape: "round", color: "indigo", crest: "fan" });
  for (const bad of ["", "round-indigo", "round-indigo-fan-x", "Round-indigo-fan", 5, null]) assert.equal(lookFromKey(bad), null, String(bad));
  const seen = new Set<string>();
  let n = 0;
  const random = () => ((n++ * 0.37) % 1);
  for (let i = 0; i < 50; i++) {
    const look: Look = randomLook(random);
    assert.deepEqual(parseLook(look), look);
    seen.add(lookKey(look));
  }
  assert.ok(seen.size > 5);
  assert.deepEqual(randomLook(() => 0.9999999), { shape: "tri", color: "violet", crest: "tuft" });
  assert.deepEqual(randomLook(() => 0), { shape: "round", color: "pink", crest: "heart" });
});

test("every look renders", () => {
  for (const shape of LOOK_SHAPES) {
    for (const color of LOOK_COLORS) {
      for (const crest of LOOK_CRESTS) {
        const look = { shape: shape.id, color: color.id, crest: crest.id };
        const image = render(birdSvg(look, { figure: "avatar" }), 48);
        assert.equal(image.width, 48);
      }
    }
  }
});
