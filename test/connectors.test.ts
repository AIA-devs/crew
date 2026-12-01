import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { applyConnectors, CONNECTORS, withConnectors } from "../server/connectors.ts";

describe("connectors per project", () => {
  test("keeps the listed connectors, denies the rest, and leaves other deny entries alone", () => {
    const next = withConnectors({ model: "x", deniedMcpServers: [{ serverName: "local-db" }, { serverName: "claude.ai Notion" }] }, ["slack", "Figma"]);
    assert.equal(next.model, "x");
    const names = (next.deniedMcpServers as { serverName: string }[]).map((entry) => entry.serverName);
    assert.equal(names[0], "local-db");
    assert.deepEqual(names.slice(1), CONNECTORS.filter((name) => name !== "Slack" && name !== "Figma").map((name) => `claude.ai ${name}`));
    const all = withConnectors(next, undefined);
    assert.deepEqual(all.deniedMcpServers, [{ serverName: "local-db" }]);
    assert.equal("deniedMcpServers" in withConnectors({ deniedMcpServers: [{ serverName: "claude.ai Slack" }] }, undefined), false);
  });

  test("writes .claude/settings.local.json in a git project, hides it from git, and is idempotent", () => {
    const root = mkdtempSync(join(tmpdir(), "crew-connectors-"));
    try {
      execFileSync("git", ["init", "-q", root]);
      assert.equal(applyConnectors(root, undefined), "unchanged");
      assert.equal(existsSync(join(root, ".claude", "settings.local.json")), false);
      assert.equal(applyConnectors(root, ["Figma"]), "written");
      const saved = JSON.parse(readFileSync(join(root, ".claude", "settings.local.json"), "utf8"));
      assert.equal(saved.deniedMcpServers.length, CONNECTORS.length - 1);
      assert.match(readFileSync(join(root, ".git", "info", "exclude"), "utf8"), /^\/\.claude\/settings\.local\.json$/m);
      assert.equal(execFileSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" }), "");
      assert.equal(applyConnectors(root, ["Figma"]), "unchanged");
      assert.equal(applyConnectors(root, undefined), "written");
      assert.deepEqual(JSON.parse(readFileSync(join(root, ".claude", "settings.local.json"), "utf8")), {});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a folder that is not a git repository gets the file without an exclude; a broken file is not overwritten", () => {
    const root = mkdtempSync(join(tmpdir(), "crew-connectors-"));
    try {
      assert.equal(applyConnectors(root, ["Slack"]), "written");
      mkdirSync(join(root, ".claude"), { recursive: true });
      writeFileSync(join(root, ".claude", "settings.local.json"), "{ broken");
      assert.throws(() => applyConnectors(root, ["Slack"]));
      assert.equal(readFileSync(join(root, ".claude", "settings.local.json"), "utf8"), "{ broken");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
