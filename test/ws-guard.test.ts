import assert from "node:assert/strict";
import { connect } from "node:net";
import { hostname } from "node:os";
import { afterEach, describe, test } from "node:test";
import WebSocket from "ws";
import { hostAllowed, machineNames, wsHostsLine } from "../server/http.ts";
import { makeApp, type TestApp, waitFor } from "./helpers.ts";

const LIST = "Box=http://box.example.ts.net:4830,Mac=http://mac.example.ts.net:4830";
const ORIGINS = "https://crew.example.ts.net:8443";
const KEY = "dGhlIHNhbXBsZSBub25jZQ==";

let app: TestApp | undefined;

afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

async function served(): Promise<{ a: TestApp; port: number }> {
  app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_ALLOWED_ORIGINS: ORIGINS } });
  return { a: app, port: await app.listen() };
}

function exchange(port: number, text: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    let data = "";
    const done = () => {
      socket.destroy();
      resolve(data.split("\r\n")[0] || "closed");
    };
    socket.on("connect", () => socket.write(text));
    socket.on("data", (chunk: Buffer) => {
      data += chunk.toString("latin1");
      if (data.includes("\r\n")) done();
    });
    socket.on("close", done);
    socket.on("error", done);
  });
}

function upgrade(port: number, host: string | null, target = "/ws"): Promise<string> {
  const hostLine = host === null ? "" : `Host: ${host}\r\n`;
  return exchange(port, `GET ${target} HTTP/1.1\r\n${hostLine}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
}

const OPEN = "HTTP/1.1 101 Switching Protocols";
const REFUSED = "HTTP/1.1 403 Forbidden";

describe("/ws: the Host of the upgrade", () => {
  test("loopback names, IP addresses, this server's own address and the hosts of CREW_ALLOWED_ORIGINS upgrade, with or without a port", async () => {
    const { port } = await served();
    for (const host of [
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      "LOCALHOST",
      `[::1]:${port}`,
      `[::ffff:127.0.0.1]:${port}`,
      "100.101.102.103:4830",
      "100.101.102.103",
      "[fd7a:115c:a1e0::1]:4830",
      "box.example.ts.net:4830",
      "Box.Example.TS.net",
      "crew.example.ts.net:8443",
      "crew.example.ts.net",
    ]) {
      assert.equal(await upgrade(port, host), OPEN, host);
    }
  });

  test("the apps' own way in still opens: the web app from an allowed origin, and a client by the server's tailnet name", async () => {
    const { port } = await served();
    const open = (headers: Record<string, string>) =>
      new Promise<string>((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
        socket.on("message", () => {
          socket.close();
          resolve("open");
        });
        socket.on("unexpected-response", (_req, res) => resolve(`rejected ${res.statusCode}`));
        socket.on("error", () => resolve("error"));
      });
    assert.equal(await open({ host: "crew.example.ts.net:8443", origin: ORIGINS }), "open");
    assert.equal(await open({ host: "box.example.ts.net:4830" }), "open");
    assert.equal(await open({ host: "100.101.102.103:4830" }), "open");
    assert.equal(await open({}), "open");
  });

  test("any other Host is refused with 403, also a missing one; the event says which host, at most once a minute", async () => {
    const { a, port } = await served();
    for (const host of [
      "evil.example",
      `evil.example:${port}`,
      "1.2.3.4.evil.example",
      "127.0.0.1.evil.example",
      "localhost.evil.example",
      "box.example.ts.net.evil.example",
      "mac.example.ts.net:4830",
      "box",
      "",
      "a b",
    ]) {
      assert.equal(await upgrade(port, host), REFUSED, host || "(empty)");
    }
    assert.notEqual(await upgrade(port, null), OPEN);
    assert.deepEqual(a.store.events("ws-host-rejected").map((event) => event.detail), [{ host: "evil.example" }]);
    a.clock.advance(60_000);
    assert.equal(await upgrade(port, "rebind.example"), REFUSED);
    assert.deepEqual(a.store.events("ws-host-rejected").map((event) => event.detail), [{ host: "rebind.example" }, { host: "evil.example" }]);
  });
});

describe("/ws: this machine's own names", () => {
  test("its host name with and without the domain, a trailing dot and a name with _ upgrade; /api/directory takes the same names; the start line lists them", async () => {
    const { port } = await served();
    const names = machineNames();
    assert.ok(names.length > 0, hostname());
    for (const name of names) {
      assert.equal(await upgrade(port, `${name}:${port}`), OPEN, name);
      assert.equal(await upgrade(port, `${name.toUpperCase()}.`), OPEN, `${name}.`);
      assert.equal(await exchange(port, `GET /api/directory HTTP/1.1\r\nHost: ${name}\r\nConnection: close\r\n\r\n`), "HTTP/1.1 200 OK", name);
    }
    assert.equal(await upgrade(port, "box.example.ts.net.:4830"), OPEN);
    assert.equal(await exchange(port, "GET /api/directory HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n"), "HTTP/1.1 403 Forbidden");
  });

  test("the accepted names, pure: domain and short name, lower case, no trailing dot, loopback names not repeated", () => {
    assert.deepEqual(machineNames("Studio.Local."), ["studio.local", "studio"]);
    assert.deepEqual(machineNames("box"), ["box"]);
    assert.deepEqual(machineNames(""), []);
    const machine = machineNames("Studio.Local");
    assert.equal(hostAllowed("studio:4830", null, [], true, machine), true);
    assert.equal(hostAllowed("studio.local.", null, [], false, machine), true);
    assert.equal(hostAllowed("my_box.example.ts.net:4830", "http://my_box.example.ts.net:4830", [], false, machine), true);
    assert.equal(hostAllowed("studio.evil.example", null, [], true, machine), false);
    assert.equal(hostAllowed(".", null, [], true, machine), false);
    assert.equal(wsHostsLine("http://box.example.ts.net.:4830", ["https://crew.example.ts.net:8443", "http://localhost:5173"], machine), "ws hosts: box.example.ts.net, crew.example.ts.net, studio.local, studio, loopback, any IP address");
  });
});

describe("a request target that does not parse", () => {
  test("is 400 on a plain request and on an upgrade, never an exception, and the server keeps answering", async () => {
    const { a, port } = await served();
    const errors: unknown[] = [];
    const caught = (error: unknown) => errors.push(error);
    process.on("uncaughtException", caught);
    try {
      for (const target of ["//[", "//", "//a b", "http://[::1"]) {
        assert.equal(await exchange(port, `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`), "HTTP/1.1 400 Bad Request", target);
        assert.equal(await exchange(port, `POST ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`), "HTTP/1.1 400 Bad Request", target);
        assert.equal(await upgrade(port, "127.0.0.1", target), "HTTP/1.1 400 Bad Request", target);
      }
    } finally {
      process.off("uncaughtException", caught);
    }
    assert.deepEqual(errors, []);
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
    assert.deepEqual(a.store.events("http-error"), []);
  });
});

describe("call.switch refusals in the log", () => {
  test("ws-rejected for call.switch is written at most once a minute per socket", async () => {
    const { a, port } = await served();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("message", () => resolve());
      socket.once("error", reject);
    });
    const rejected = () => a.store.events("ws-rejected").filter((event) => (event.detail as { frame?: string }).frame === "call.switch");
    for (let n = 0; n < 300; n += 1) socket.send(JSON.stringify({ t: "call.switch", callId: `c${n}`, to: { agentId: "alpha" } }));
    socket.send(JSON.stringify({ t: "ping" }));
    await waitFor(() => rejected().length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(rejected().length, 1);
    a.clock.advance(60_000);
    socket.send(JSON.stringify({ t: "call.switch", callId: "late", to: { agentId: "alpha" } }));
    await waitFor(() => rejected().length >= 2);
    const other = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve) => other.once("message", () => resolve()));
    other.send(JSON.stringify({ t: "call.switch", callId: "other", to: { agentId: "alpha" } }));
    await waitFor(() => rejected().length >= 3);
    socket.close();
    other.close();
  });
});
