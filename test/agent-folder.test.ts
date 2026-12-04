import assert from "node:assert/strict";
import { test } from "node:test";
import { agentFolder, folderSlug, foldName } from "../web/src/agentFolder.ts";

const VECTORS: [string, string][] = [
  ["Marketing", "marketing"],
  ["  Claude   Workers ", "claude-workers"],
  ["Мой Помощник", "moy-pomoshchnik"],
  ["Хорошая щука", "khoroshaya-shchuka"],
  ["Объявления и цены", "obyavleniya-i-tseny"],
  ["Ёжик в тумане", "ezhik-v-tumane"],
  ["Чайник-2", "chaynik-2"],
  ["Юла · Эхо", "yula-ekho"],
  ["Їжак Ґава", "yizhak-gava"],
  ["RVN / HeartBit!", "rvn-heartbit"],
  ["Café", "caf"],
  ["!!!", ""],
  ["ъь", ""],
  ["a".repeat(39) + " b", "a".repeat(39)],
  ["x".repeat(45), "x".repeat(40)]
];

test("the web folder line uses the slug rule of section 20.3", () => {
  for (const [name, slug] of VECTORS) assert.equal(folderSlug(name), slug, name);
});

test("the folder line joins the projects folder and the slug", () => {
  assert.equal(agentFolder("~/projects", "marketing"), "~/projects/marketing");
  assert.equal(agentFolder("~/projects/", "marketing"), "~/projects/marketing");
  assert.equal(agentFolder("/srv/agents", "rvn"), "/srv/agents/rvn");
  assert.equal(foldName("  a \n b  "), "a b");
});
