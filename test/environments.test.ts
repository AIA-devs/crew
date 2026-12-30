import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { loadConfig, parseEnvironments } from "../server/config.ts";
import { environmentsOf } from "../web/src/environments.ts";
import { makeApp, type TestApp } from "./helpers.ts";

describe("environments (other Crew servers to switch to)", () => {
  let app: TestApp | undefined;
  let other: TestApp | undefined;
  afterEach(async () => {
    await app?.cleanup();
    await other?.cleanup();
    app = undefined;
    other = undefined;
  });

  test("CREW_ENVIRONMENTS is a list of Name=URL; bad entries are dropped", () => {
    const many = Array.from({ length: 7 }, (_, n) => `Server ${n + 1}=https://s${n + 1}.example.ts.net`).join(",");
    assert.deepEqual(parseEnvironments(many).map((e) => e.name), ["Server 1", "Server 2", "Server 3", "Server 4", "Server 5", "Server 6", "Server 7"]);
    assert.deepEqual(parseEnvironments(" Alpha = https://a.example.ts.net:8443/ , Beta=https://b.example.ts.net:8444 "), [
      { name: "Alpha", url: "https://a.example.ts.net:8443" },
      { name: "Beta", url: "https://b.example.ts.net:8444" },
    ]);
    assert.deepEqual(parseEnvironments("NoUrl,=https://x.example,Bad=ftp://x.example,Js=javascript:alert(1),Ok=http://box:4830"), [{ name: "Ok", url: "http://box:4830" }]);
    assert.deepEqual(parseEnvironments(undefined), []);
    assert.deepEqual(loadConfig({ CREW_ENVIRONMENTS: "A=https://a.example" }).environments, [{ name: "A", url: "https://a.example" }]);
    assert.deepEqual(loadConfig({}).environments, []);
  });

  test("GET /api/environments returns the configured list", async () => {
    app = makeApp({ env: { CREW_ENVIRONMENTS: "Alpha=https://a.example.ts.net:8443,Beta=https://b.example.ts.net:8444" } });
    const port = await app.listen();
    const response = await fetch(`http://127.0.0.1:${port}/api/environments`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      environments: [
        { name: "Alpha", url: "https://a.example.ts.net:8443", front: null },
        { name: "Beta", url: "https://b.example.ts.net:8444", front: null },
      ],
    });
  });

  test("each entry of /api/environments names its server's front agent: this server's from its own setting, another's from the directory cache without waiting for it", async () => {
    const ports: Record<string, number> = {};
    let asked = 0;
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(url));
      asked += 1;
      return fetch(`http://127.0.0.1:${ports[target.host]}${target.pathname}`, init);
    }) as typeof fetch;
    const list = "A=http://a.test,B=http://b.test";
    app = makeApp({ env: { CREW_ENVIRONMENTS: list, CREW_ENVIRONMENT: "A", CREW_FRONT_AGENT: "alpha" }, overrides: { fetch: fetcher } });
    other = makeApp({ env: { CREW_ENVIRONMENTS: list, CREW_ENVIRONMENT: "B", CREW_FRONT_AGENT: "beta" } });
    ports["a.test"] = await app.listen();
    ports["b.test"] = await other.listen();
    const read = async () => ((await (await fetch(`http://127.0.0.1:${ports["a.test"]}/api/environments`)).json()) as { environments: { name: string; front: unknown }[] }).environments;
    const first = await read();
    assert.deepEqual(first, [
      { name: "A", url: "http://a.test", front: { agentId: "alpha", name: app.agents.displayName("alpha") } },
      { name: "B", url: "http://b.test", front: null },
    ]);
    assert.equal(asked, 1, "the read started the directory request in the background");
    await app.directory.all();
    assert.deepEqual((await read())[1], { name: "B", url: "http://b.test", front: { agentId: "beta", name: other.agents.displayName("beta") } });
    assert.equal(asked, 1, "a fresh cache entry is not asked again");
  });

  test("the page marks the environment it was loaded from and shows nothing for fewer than two", () => {
    const body = { ok: true, environments: [{ name: "Alpha", url: "https://a.example.ts.net:8443" }, { name: "Beta", url: "https://b.example.ts.net:8444" }, { name: 3, url: "x" }] };
    assert.deepEqual(environmentsOf(body, "https://b.example.ts.net:8444"), [
      { name: "Alpha", url: "https://a.example.ts.net:8443", current: false, front: null },
      { name: "Beta", url: "https://b.example.ts.net:8444", current: true, front: null },
    ]);
    assert.deepEqual(environmentsOf({ ok: true, environments: [{ name: "Only", url: "https://a.example" }] }, "https://a.example"), []);
    assert.deepEqual(environmentsOf(null, "https://a.example"), []);
  });
});
