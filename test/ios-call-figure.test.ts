import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { OUTPUT, birdScript, buildCallFigure, figureCss, motionScript } from "../scripts/ios-call-figure.ts";
import { BIRD_CSS } from "../web/src/brand/bird.ts";

const root = join(import.meta.dirname, "..");

describe("iPhone call figure page", () => {
  test("the page in the app is built from the web's own art, ring styles and motion, and is up to date", () => {
    assert.equal(readFileSync(OUTPUT, "utf8"), buildCallFigure(), "run: node --no-warnings scripts/ios-call-figure.ts");
  });

  test("it takes the web's call ring and figure rules and nothing of the rest of the page", () => {
    const css = figureCss(readFileSync(join(root, "web", "src", "styles.css"), "utf8"));
    for (const rule of [".ph-listening .r1{", ".ph-speaking .r1{", '.call-stage:not([data-amp="live"]) .ph-speaking .r1{', ".ph-thinking .arc rect{", ".rings-phone{", ".rings-ring{", "@keyframes ping{", "@keyframes breathe{", "@keyframes arc-run{", ".avatar-art > svg{", "--ease-enter:"]) assert.ok(css.includes(rule), rule);
    assert.ok(!/(^|\n)\.call-stage\{/.test(css), "not the stage layout");
    assert.ok(!css.includes(".ring-card"), "not the incoming card");
    assert.ok(!css.includes(".rings-desk"), "not the desktop size");
    assert.ok(!css.includes(".is-phone"), "not the phone page layout");
  });

  test("every agent figure of the web is in the page, and the motion script is plain JavaScript", () => {
    const page = buildCallFigure();
    for (const file of readdirSync(join(root, "web", "src", "brand", "art")).filter((name) => name.endsWith(".svg") && !/^(logo|mark|app-icon)/.test(name))) {
      assert.ok(page.includes(`"${file.replace(/\.svg$/, "")}":{"body":"\\u003csvg`), file);
    }
    const motion = motionScript(readFileSync(join(root, "web", "src", "figureMotion.ts"), "utf8"));
    assert.ok(motion.startsWith("function runFigureMotion(el, read)") || /\n?function runFigureMotion\(el, read\)/.test(motion), motion.slice(0, 120));
    assert.ok(!/\bexport\b|: (number|boolean|HTMLElement)\b|FigureLevels/.test(motion));
    new Function(motion);
  });

  test("the bird generator is bundled as plain JavaScript, so a look draws the generated bird with its own motion", () => {
    const page = buildCallFigure();
    const bird = birdScript(readFileSync(join(root, "web", "src", "brand", "bird.ts"), "utf8"), readFileSync(join(root, "web", "src", "brand", "svg.ts"), "utf8"));
    assert.ok(page.includes(bird));
    assert.ok(page.includes(BIRD_CSS));
    assert.ok(!/\bexport\b|: Look\b|: LookColorEntry\b|readonly /.test(bird));
    const api = new Function(`${bird}\nreturn BIRD;`)() as { birdSvg: (look: unknown, options: unknown) => string; svgTint: (svg: string) => string | null; parseLook: (value: unknown) => unknown; lookKey: (look: unknown) => string; prepareSvg: (key: string, raw: string) => { body: string } };
    const look = api.parseLook({ shape: "tri", color: "teal", crest: "antenna" });
    assert.deepEqual(look, { shape: "tri", color: "teal", crest: "antenna" });
    assert.equal(api.parseLook({ shape: "hex", color: "teal", crest: "antenna" }), null);
    assert.equal(api.lookKey(look), "tri-teal-antenna");
    assert.equal(api.svgTint(api.birdSvg(look, { figure: "avatar" })), "20, 184, 166");
    assert.equal(api.svgTint(api.birdSvg(look, { figure: "full" })), null);
    const body = api.prepareSvg("look", api.birdSvg(look, { figure: "full", state: "speaking" })).body;
    assert.ok(body.startsWith('<svg width="100%" height="100%" aria-hidden="true"'), body.slice(0, 80));
    assert.ok(body.includes('data-crest="antenna"') && body.includes('data-state="speaking"'));
    for (const piece of ['BIRD.parseLook(options.look)', 'variant === "picker"', "lookHtml(lookShown, size, state)"]) assert.ok(page.includes(piece), piece);
  });
});
