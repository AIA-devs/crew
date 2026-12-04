import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

const root = join(import.meta.dirname, "..");

function swiftFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return swiftFiles(path);
    return entry.name.endsWith(".swift") ? [path] : [];
  });
}

function block(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

const sources = [...swiftFiles(join(root, "ios", "App")), ...swiftFiles(join(root, "ios", "Shared"))].map((path) => ({ path, text: readFileSync(path, "utf8") }));

function readsModel(): Set<string> {
  const names = new Set<string>();
  for (const { text } of sources) {
    for (const match of text.matchAll(/\bstruct (\w+)\s*:[^{]*\{/g)) {
      if (/@Environment\(CrewModel\.self\)/.test(block(text, match.index + match[0].length - 1))) names.add(match[1]);
    }
  }
  return names;
}

describe("iPhone and Mac app presentations", () => {
  test("every sheet, cover and popover whose view reads CrewModel hands the model in", () => {
    const needsModel = readsModel();
    assert.ok(needsModel.has("AnswerSheet") && needsModel.has("SettingsView"), "the scan finds the views that read the model");
    const missing: string[] = [];
    let checked = 0;
    for (const { path, text } of sources) {
      for (const match of text.matchAll(/\.(sheet|fullScreenCover|popover)\((?:[^{}]|\{[^{}]*\})*?\)\s*\{/g)) {
        const content = block(text, match.index + match[0].length - 1);
        const view = content.match(/^\{\s*(?:\([^)]*\)\s*in\s*)?(?:\w+\s+in\s*)?(\w+)/)?.[1] ?? "";
        if (!needsModel.has(view)) continue;
        checked++;
        if (!content.includes(".environment(model)")) missing.push(`${path.slice(root.length + 1)}:${text.slice(0, match.index).split("\n").length} ${view}`);
      }
    }
    assert.ok(checked >= 6, `found ${checked} presentations of views that read the model`);
    assert.deepEqual(missing, []);
  });
});
