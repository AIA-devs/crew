import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { LocalProxy, type ProxyResponse } from "../server/presentation/localProxy.ts";

const refused = { message: "Test app request unavailable." };
const get = (path: string) => ({ method: "GET", path });
const text = (response: ProxyResponse) => Buffer.from(response.body, "base64").toString("utf8");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function app(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const proxy = new LocalProxy(origin);
  t.after(() => {
    proxy.close();
    server.close();
    server.closeAllConnections();
  });
  return { origin, proxy };
}

test("a viewer loads pages, modules and binary assets and writes during a long poll", { timeout: 5000 }, async t => {
  const font = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 0xff, 0x80]);
  const id = "13a198bb-74df-4e31-b260-e37540ab7b9d";
  const waiting = deferred<void>();
  const write = deferred<string>();
  const received: string[] = [];
  const { proxy, origin } = await app(t, async (req, res) => {
    received.push(...Object.keys(req.headers).filter(key => !["host", "connection", "accept-encoding", "content-type", "content-length"].includes(key)));
    assert.equal("http://" + req.headers.host, origin);
    assert.equal(req.headers["accept-encoding"], "identity");
    res.setHeader("set-cookie", "example=fixture");
    res.setHeader("x-private", "never exposed");
    switch (req.url) {
      case "/": return res.writeHead(200, { "content-type": "text/html; charset=UTF-8" }).end("<h1>Проба 🐦</h1>");
      case "/assets/index-AB.js": return res.writeHead(200, { "content-type": "text/javascript" }).end("export default 2");
      case "/assets/app-icon-12.svg": return res.writeHead(200, { "content-type": "image/svg+xml" }).end("<svg/>");
      case "/assets/style.css": return res.writeHead(200, { "content-type": "text/css" }).end("body{}");
      case "/assets/inter-cyr-AB.woff2": return res.writeHead(200, { "content-type": "font/woff2" }).end(font);
      case "/practice/open": return res.writeHead(200, { "content-type": "text/plain" }).end(id);
      case "/practice/read/" + id:
        waiting.resolve();
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ text: await write.promise }]));
      case "/practice/write/" + id: {
        const parts = [];
        for await (const chunk of req) parts.push(chunk);
        assert.equal(req.headers["content-type"], "application/json");
        write.resolve(Buffer.concat(parts).toString());
        return res.writeHead(204).end();
      }
      default: res.writeHead(404).end();
    }
  });
  const first = await proxy.request(get("/"));
  assert.deepEqual(first, { status: 200, path: "/", contentType: "text/html", body: Buffer.from("<h1>Проба 🐦</h1>").toString("base64") });
  assert.equal((await proxy.request({ method: "HEAD", path: "/" })).body, "");
  const assets = await Promise.all(["index-AB.js", "app-icon-12.svg", "style.css", "inter-cyr-AB.woff2"].map(name => proxy.request(get("/assets/" + name))));
  assert.deepEqual(assets.map(r => r.contentType), ["text/javascript", "image/svg+xml", "text/css", "font/woff2"]);
  assert.deepEqual(Buffer.from(assets[3].body, "base64"), font);
  assert.equal(text(await proxy.request({ path: "/practice/open", method: "POST" })), id);
  const poll = proxy.request(get("/practice/read/" + id));
  await waiting.promise;
  const body = JSON.stringify({ t: "todo.add", title: "Задача 🐦" });
  const saved = await proxy.request({ path: "/practice/write/" + id, method: "POST", contentType: "application/json", body });
  assert.equal(saved.status, 204);
  assert.deepEqual(JSON.parse(text(await poll)), [{ text: body }]);
  assert.deepEqual(received, []);
});

test("test data reaches one backend using only the requested method and permitted media type", async t => {
  let value = "";
  const { proxy } = await app(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks).toString();
    if (req.method === "POST") value = data;
    if (req.method === "PATCH") value = JSON.parse(data).name;
    if (req.method === "DELETE") value = "";
    res.end(value);
  });
  const plain = "🐦".repeat(16384);
  const request = { path: "/value", method: "POST", body: plain };
  assert.equal(text(await proxy.request(request)), plain);
  await assert.rejects(proxy.request({ ...request, body: plain + "a" }), refused);
  assert.equal(text(await proxy.request(get("/value"))), plain);
  await proxy.request({ path: "/value", method: "PATCH", body: '{"name":"Café"}', contentType: "application/json" });
  assert.equal(text(await proxy.request(get("/value"))), "Café");
  await proxy.request({ path: "/value", method: "DELETE" });
  assert.equal(text(await proxy.request(get("/value"))), "");
});

test("each redirect is checked, 303 clears the form and 307 preserves UTF-8 data", async t => {
  let escaped = false;
  const other = await app(t, (_, res) => { escaped = true; res.end(); });
  const requests: unknown[] = [];
  const { proxy, origin } = await app(t, async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    requests.push([req.method, req.url, req.headers["content-type"], Buffer.concat(parts).toString()]);
    if (req.url === "/form") return res.writeHead(303, { location: origin + "/pages/go" }).end();
    if (req.url === "/pages/go") return res.writeHead(302, { location: "next?q=a%20b#done" }).end();
    if (req.url === "/put") return res.writeHead(307, { location: "/target" }).end();
    if (req.url === "/leave") return res.writeHead(301, { location: "/trap" }).end();
    if (req.url === "/trap") return res.writeHead(308, { location: other.origin + "/anything" }).end();
    if (req.url === "/with-userinfo") return res.writeHead(302, { location: origin.replace("://", "://user:pw@") + "/" }).end();
    if (req.url === "/loop") return res.writeHead(302, { location: "/loop" }).end();
    if (req.url === "/sign") return res.writeHead(302, { location: "/sign-in" }).end();
    res.end("done");
  });
  const form = "name=Warm+day&quantity=2";
  const reply = await proxy.request({ method: "POST", path: "/form", body: form, contentType: "application/x-www-form-urlencoded;charset=UTF-8" });
  assert.equal(reply.path, "/pages/next?q=a%20b");
  assert.equal(text(reply), "done");
  await proxy.request({ method: "PUT", path: "/put", body: "Café", contentType: "text/plain; charset=utf-8" });
  assert.deepEqual(requests.splice(0), [
    ["POST", "/form", "application/x-www-form-urlencoded", form], ["GET", "/pages/go", undefined, ""],
    ["GET", "/pages/next?q=a%20b", undefined, ""], ["PUT", "/put", "text/plain", "Café"], ["PUT", "/target", "text/plain", "Café"],
  ]);
  await assert.rejects(proxy.request(get("/leave")), refused);
  await assert.rejects(proxy.request(get("/with-userinfo")), refused);
  await assert.rejects(proxy.request(get("/sign")), refused);
  assert.equal(escaped, false);
  assert.equal(requests.length, 4);
  requests.length = 0;
  await assert.rejects(proxy.request(get("/loop")), refused);
  assert.equal(requests.length, 5);
});

test("malformed capabilities, sensitive data and unsupported bodies never reach the test app", async t => {
  let count = 0;
  const { proxy, origin } = await app(t, (_, res) => { count++; res.end(); });
  for (const bad of [origin + "/", origin + "/base", origin.replace("http:", "https:"), origin.replace("127.0.0.1", "localhost"),
    "http://127.0.0.1:1023", "http://127.0.0.1:65536", "http://a@127.0.0.1:65535"]) {
    assert.throws(() => new LocalProxy(bad), refused);
  }
  const post = { path: "/data", method: "POST" };
  for (const bad of [
    null, {}, [], get(origin), get("//127.0.0.1/"), get("/\\evil"), get("/%2Fhost"), get("/%5Cpath"),
    get("/%252fhost"), get("/.env"), get("/.git/config"), get("/log%69n"), get("/auth/callback"),
    get("/reset-password"), get("/api/s%69gn-in"), get("/items?api%4Bey=fixture"), get("/items?url=https%3A%2F%2Fexample.invalid"),
    get("/items?%2574oken=fixture"), get("/items?token=fixture"), get("/items?action=login"), get("/passkey"), get("/api/log-on"),
    get("/a\nb"), get("/%00"), get("/%FF"), get("/" + "a".repeat(4096)),
    { ...post, headers: { authorization: "Bearer example" } }, { ...post, cookie: "x" }, { ...post, method: "CONNECT" },
    { ...get("/"), body: "query" }, { ...post, body: "🐦".repeat(16385) }, { ...post, body: "ok", contentType: "multipart/form-data" },
    { ...post, body: "ok", contentType: "text/plain\r\nx-test: secret" }, { ...post, body: "secret=example" },
    { ...post, body: '{"nested":[{"apiKey":"no"}]}', contentType: "application/json" },
    { ...post, body: '{"authorization":"no"}', contentType: "text/plain" },
    { ...post, body: '{"t":"secret.answer"}' }, { ...post, body: '{"message":"Bearer example"}' },
    { ...post, body: '{"passcode":"no"}' }, { ...post, body: '{"userName":"no"}' }, { ...post, body: '{"otp":"no"}' },
    { ...post, body: '{"verificationCode":"no"}' }, { ...post, body: '{"ssn":"no"}' }, { ...post, body: '{"pa\\u200bssword":"no"}' },
    { ...post, body: 'action=signin', contentType: "application/x-www-form-urlencoded" },
    { ...post, body: '{', contentType: "application/json" }, { ...post, body: "x=1&cardNumber=0", contentType: "application/x-www-form-urlencoded" },
    { ...post, body: "billing%5Bcvv%5D=0", contentType: "application/x-www-form-urlencoded" },
    { ...post, body: "a=1&pa%73sword=x", contentType: "application/x-www-form-urlencoded" },
  ]) await assert.rejects(proxy.request(bad), refused);
  assert.equal(count, 0);
});

test("unsupported, authenticated, incomplete and oversized replies are rejected", async t => {
  const { proxy } = await app(t, (req, res) => {
    switch (req.url) {
      case "/archive": return res.writeHead(200, { "content-type": "application/octet-stream" }).end("bytes");
      case "/attachment": return res.writeHead(200, { "content-disposition": "attachment" }).end("bytes");
      case "/challenge": return res.writeHead(401, { "www-authenticate": "Basic" }).end("test");
      case "/short": return res.writeHead(200, { "content-length": 20 }).end("short");
      case "/large": return res.writeHead(200, { "content-length": 9 * 1024 * 1024 }).end();
      case "/stream":
        res.writeHead(200, { "content-type": "image/jpeg" });
        for (let i = 0; i < 9; i++) res.write(Buffer.alloc(1024 * 1024));
        return res.end();
      default: res.end();
    }
  });
  for (const path of ["/archive", "/attachment", "/challenge", "/short", "/large", "/stream"]) {
    await assert.rejects(proxy.request(get(path)), refused);
  }
});

test("closing cancels active streams and pending headers and invalidates just this viewer", { timeout: 5000 }, async t => {
  let starts = 0;
  let ends = 0;
  const waiting = deferred<void>();
  const drained = deferred<void>();
  const { proxy, origin } = await app(t, (req, res) => {
    if (req.url === "/ready") return res.end("ready");
    if (req.url === "/partial") res.write("part");
    if (++starts === 12) waiting.resolve();
    res.on("close", () => { if (++ends === 12) drained.resolve(); });
  });
  const pending = Promise.allSettled(Array.from({ length: 12 }, (_, i) => proxy.request(get(i % 2 ? "/partial" : "/wait"))));
  await waiting.promise;
  await assert.rejects(proxy.request(get("/ready")), refused);
  proxy.close();
  proxy.close();
  assert.ok((await pending).every(r => r.status === "rejected" && r.reason.message === refused.message));
  await drained.promise;
  await assert.rejects(proxy.request(get("/ready")), refused);
  const next = new LocalProxy(origin);
  t.after(() => next.close());
  assert.equal(text(await next.request(get("/ready"))), "ready");
});

test("each viewer has a bounded request burst", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 });
  const { proxy } = await app(t, (_, res) => res.end("ok"));
  for (let i = 0; i < 10; i++) await Promise.all(Array.from({ length: 12 }, () => proxy.request(get("/"))));
  await assert.rejects(proxy.request(get("/")), refused);
  t.mock.timers.tick(10001);
  assert.equal(text(await proxy.request(get("/"))), "ok");
});

test("the viewer has time to finish loading after a slow bind but cannot hold a stalled demo open", async t => {
  const { LocalDemo } = await import("../server/presentation/localDemo.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let token: unknown;
  const start = () => new LocalDemo("http://127.0.0.1:7011", () => {}, data => { token = data.token; return true; }, () => true);
  const bind = (demo: InstanceType<typeof LocalDemo>) =>
    demo.control({ op: "ready", epoch: demo.state.epoch, viewer: "f".repeat(32) });
  const slow = start();
  const first = slow.open();
  t.mock.timers.tick(12_000);
  assert.ok(bind(slow));
  t.mock.timers.tick(12_000);
  assert.ok(slow.control({ op: "loaded", token, epoch: slow.state.epoch, view: { scrollY: 0, visible: ["Hello"] } }));
  await first;
  await slow.close();
  const stalled = start();
  const second = assert.rejects(stalled.open(), /did not open/);
  t.mock.timers.tick(20_001);
  await second;
  await stalled.close();
  const repeated = start();
  const last = assert.rejects(repeated.open(), /did not open/);
  for (let attempt = 0; attempt < 4; attempt++) {
    t.mock.timers.tick(14_000);
    assert.ok(bind(repeated));
  }
  t.mock.timers.tick(4_001);
  await last;
  await repeated.close();
});
