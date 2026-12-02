import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { quoteText } from "../server/actions.ts";
import { plainText as pushPlainText } from "../server/push/policy.ts";
import { codeFilePath, findFilePaths, targetFilePath } from "../web/src/filePaths.ts";
import { plainText as webPlainText } from "../web/src/util.ts";

type Target = { path: string; line: number | null };
type Fixture = {
  text: { in: string; out: { match: string; path: string; line: number | null }[] }[];
  code: { in: string; out: Target | null }[];
  target: { in: string; base: string | null; out: Target | null }[];
};

const fixture = JSON.parse(readFileSync(new URL("../ios/CrewKit/Tests/CrewKitTests/Fixtures/file-paths.json", import.meta.url), "utf8")) as Fixture;

describe("file paths in text", () => {
  for (const c of fixture.text) {
    test(JSON.stringify(c.in), () => {
      const found = findFilePaths(c.in);
      assert.deepEqual(
        found.map(({ match, path, line }) => ({ match, path, line })),
        c.out
      );
      for (const f of found) assert.equal(c.in.slice(f.index, f.index + f.match.length), f.match);
    });
  }
});

describe("file paths in inline code", () => {
  for (const c of fixture.code) {
    test(JSON.stringify(c.in), () => {
      assert.deepEqual(codeFilePath(c.in), c.out);
    });
  }
});

describe("file paths in link targets", () => {
  for (const c of fixture.target) {
    test(`${JSON.stringify(c.in)} from ${JSON.stringify(c.base)}`, () => {
      assert.deepEqual(targetFilePath(c.in, c.base), c.out);
    });
  }
});

describe("plain text previews keep the ~ of a path", () => {
  const md = "Готово: `~/chats/a.md`, ~~old~~ **new** ~/b/c.txt";
  const flat = "Готово: ~/chats/a.md, old new ~/b/c.txt";
  test("chat list, reply quote and question previews on the page", () => assert.equal(webPlainText(md), flat));
  test("the quote an agent gets with a reply", () => assert.equal(quoteText(md), flat));
  test("push notification text", () => assert.equal(pushPlainText(md), flat));
});
