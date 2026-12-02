import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { OUTPUT, buildCallFigure, figureCss, motionScript } from "../scripts/ios-call-figure.ts";

const root = join(import.meta.dirname, "..");

describe("iPhone call figure page", () => {
  test("the page in the app is built from the web's own art, ring styles and motion, and is up to date", () => {
    assert.equal(readFileSync(OUTPUT, "utf8"), buildCallFigure(), "run: node --no-warnings scripts/ios-call-figure.ts");
  });

  test("it takes the web's call ring and figure rules and nothing of the rest of the page", () => {
    const css = figureCss(readFileSync(join(root, "web", "src", "styles.css"), "utf8"));
    for (const rule of [".ph-listening .r1{", ".ph-speaking .r2{", '.call-stage:not([data-amp="live"]) .ph-speaking .r1{', ".ph-thinking .arc{", ".rings-phone{", ".rings-ring .r1{", "@keyframes ping{", "@keyframes breathe{", "@keyframes spin{", ".avatar-art > svg{", "--ease-enter:"]) assert.ok(css.includes(rule), rule);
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
});
