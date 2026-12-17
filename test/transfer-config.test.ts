import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { environmentName, loadConfig, repoRoot } from "../server/config.ts";
import { makeApp, type TestApp, tempDir } from "./helpers.ts";

const LIST = "Box=https://box.example.ts.net,Mac=https://mac.example.ts.net:8443/,Lab=http://lab.example:4830";

describe("this server's name and front agent (CREW_ENVIRONMENT, CREW_FRONT_AGENT)", () => {
  let app: TestApp | undefined;
  afterEach(async () => {
    await app?.cleanup();
    app = undefined;
  });

  test("CREW_ENVIRONMENT names this server among CREW_ENVIRONMENTS, case ignored; a name not in the list stops the start", () => {
    assert.equal(loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: " mac " }).environmentName, "Mac");
    assert.equal(loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box" }).environmentName, "Box");
    assert.throws(() => loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Laptop" }), { message: 'CREW_ENVIRONMENT "Laptop" is not one of CREW_ENVIRONMENTS (Box, Mac, Lab)' });
    assert.throws(() => loadConfig({ CREW_ENVIRONMENT: "Laptop" }), { message: 'CREW_ENVIRONMENT "Laptop" is not one of CREW_ENVIRONMENTS (none)' });
  });

  test("two CREW_ENVIRONMENTS names that differ only by case stop the start", () => {
    assert.throws(() => loadConfig({ CREW_ENVIRONMENTS: `${LIST},MAC=https://other.example` }), { message: 'CREW_ENVIRONMENTS names "MAC" twice' });
    assert.throws(() => loadConfig({ CREW_ENVIRONMENTS: "Box=https://a.example,Box=https://b.example" }), { message: 'CREW_ENVIRONMENTS names "Box" twice' });
    assert.deepEqual(loadConfig({ CREW_ENVIRONMENTS: LIST }).environments.map((env) => env.name), ["Box", "Mac", "Lab"]);
  });

  test("unset, it is the one entry whose origin is among CREW_ALLOWED_ORIGINS; none or several is no name", () => {
    assert.equal(loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ALLOWED_ORIGINS: "https://other.example, https://mac.example.ts.net:8443/" }).environmentName, "Mac");
    assert.equal(loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ALLOWED_ORIGINS: "https://other.example" }).environmentName, null);
    assert.equal(loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ALLOWED_ORIGINS: "https://box.example.ts.net,http://lab.example:4830" }).environmentName, null);
    assert.equal(loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ALLOWED_ORIGINS: "https://mac.example.ts.net" }).environmentName, null, "the port is part of the origin");
    assert.equal(loadConfig({}).environmentName, null);
    assert.equal(environmentName(undefined, [{ name: "A", url: "https://a.example/crew" }], ["https://a.example"]), "A");
  });

  test("CREW_FRONT_AGENT is an agent id, blank is none", () => {
    assert.equal(loadConfig({ CREW_FRONT_AGENT: " front " }).frontAgent, "front");
    assert.equal(loadConfig({ CREW_FRONT_AGENT: "  " }).frontAgent, null);
    assert.equal(loadConfig({}).frontAgent, null);
  });

  test("a CREW_FRONT_AGENT that is no active agent is treated as unset and logged once at start as front-agent-missing", async () => {
    app = makeApp({ env: { CREW_FRONT_AGENT: "ghost" } });
    assert.equal(app.transfers.front(), null);
    assert.deepEqual(app.store.events("front-agent-missing").map((event) => event.detail), [{ frontAgent: "ghost", front: null }]);
    await app.cleanup();
    app = makeApp({ env: { CREW_FRONT_AGENT: "beta" } });
    assert.equal(app.transfers.front(), "beta");
    assert.deepEqual(app.store.events("front-agent-missing"), []);
    await app.cleanup();
    app = makeApp({ agents: (defaults) => defaults.slice(0, 1) });
    assert.equal(app.transfers.front(), "alpha", "the only agent is the front agent");
  });

  test("the server refuses to start with an unknown CREW_ENVIRONMENT or a name listed twice, in one line", () => {
    const dir = tempDir();
    const start = (env: Record<string, string>) =>
      spawnSync(process.execPath, ["--no-warnings", join(repoRoot, "server/main.ts")], {
        env: { PATH: process.env.PATH ?? "", HOME: dir, CREW_CONFIG_DIR: join(dir, "config"), CREW_HOME: join(dir, "home"), ...env },
        encoding: "utf8",
        timeout: 20_000,
      });
    const unknown = start({ CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Laptop" });
    assert.equal(unknown.status, 1);
    assert.equal(unknown.stderr, 'crew: cannot start: CREW_ENVIRONMENT "Laptop" is not one of CREW_ENVIRONMENTS (Box, Mac, Lab)\n');
    const twice = start({ CREW_ENVIRONMENTS: `${LIST},lab=http://lab.other:4830` });
    assert.equal(twice.status, 1);
    assert.equal(twice.stderr, 'crew: cannot start: CREW_ENVIRONMENTS names "lab" twice\n');
  });

  test("the area file of a routing-only front agent names nobody", () => {
    const text = readFileSync(join(repoRoot, "config/global-agent.example.md"), "utf8");
    assert.match(text, /^## Your area: \{\{name\}\}\n/);
    assert.doesNotMatch(text, /Andrei|Андре|claude-box|tail44dc01|orchestrator|Tbilisi|recapp|KMW2MBWU83|Ethflow/i);
    assert.match(text, /crew transfer <Server>\/<agent>/);
    assert.match(text, /crew directory/);
  });
});
