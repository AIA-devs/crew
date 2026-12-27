import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { boot, makeApp, png, sentTo, type TestApp } from "./helpers.ts";

type Reply = { status: number; body: { ok: boolean; error?: string; file?: { id: string; name: string }; share?: { state: string; files: Record<string, { id: string }>; error?: string } } };

const ID = "5ba5e0c0ffee5ba5e0c0ffee";

describe("a message shared from another app", () => {
  let app: TestApp;
  let port = 0;
  afterEach(async () => {
    await app?.cleanup();
  });

  const call = async (path: string, init?: RequestInit): Promise<Reply> => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, init);
    return { status: answer.status, body: (await answer.json()) as Reply["body"] };
  };
  const put = (part: number, name: string, body: BodyInit, id = ID, agent = "alpha") => call(`/api/files?agent=${agent}&name=${encodeURIComponent(name)}&share=${id}&part=${part}`, { method: "POST", body });
  const say = (text: string, files: number, id = ID, agentId = "alpha") => call("/api/share", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, agentId, text, files }) });
  const posted = () => app.store.recentMessages("alpha", 100).filter((message) => message.role === "andrei");
  const names = () => posted().map((message) => [message.body.text, (message.body.attachments ?? []).map((file: { name: string }) => file.name)]);

  test("goes to the agent once, with its files in his order, when the last part is in; repeated uploads, a repeated message and the app's own send add nothing", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    port = await app.listen();
    assert.equal((await put(1, "снимок.png", new Uint8Array(png(10, 10)))).body.share!.state, "waiting");
    assert.equal((await say("Посмотри оба", 2)).body.share!.state, "waiting");
    assert.deepEqual(posted(), []);
    const again = await put(1, "снимок.png", new Uint8Array(png(10, 10)));
    assert.equal(again.body.file!.id, (await call(`/api/share?id=${ID}`)).body.share!.files["1"]!.id, "a repeated upload answers the file that is there");
    const last = await put(0, "договор.pdf", "%PDF-1.7");
    assert.equal(last.body.share!.state, "sent");
    assert.deepEqual(names(), [["Посмотри оба", ["договор.pdf", "снимок.png"]]]);
    assert.equal(posted()[0]!.body.clientId, ID, "the app knows its message by this id");
    assert.match(sentTo(app, alpha).at(-1)!, /\(attached: .*договор\.pdf\)\n\(attached: .*снимок\.png\)\nПосмотри оба$/);

    assert.equal((await put(0, "договор.pdf", "%PDF-1.7")).body.share!.state, "sent");
    assert.equal((await say("Посмотри оба", 2)).body.share!.state, "sent");
    const resent = app.actions.intake({ t: "send", clientId: ID, agentId: "alpha", text: "Посмотри оба", attachments: [last.body.file!.id] });
    assert.equal(resent.duplicate, true);
    assert.equal(posted().length, 1);
    assert.equal(readdirSync(join(app.fx.home, "files")).length, 2);
  });

  test("a message the app has sent itself is not sent again by parts that arrive late", async () => {
    app = makeApp();
    await boot(app);
    port = await app.listen();
    await put(0, "a.txt", "a");
    const own = app.files.save("alpha", "a.txt", "text/plain", Buffer.from("a"));
    await app.actions.intake({ t: "send", clientId: ID, agentId: "alpha", text: "Держи", attachments: [own.id] }).run();
    assert.equal((await say("Держи", 1)).body.share!.state, "sent");
    assert.equal(posted().length, 1);
  });

  test("survives a restart between the first file and the last, and one between the last file and the message", async () => {
    app = makeApp();
    await boot(app);
    port = await app.listen();
    await put(0, "a.txt", "a");
    await say("Два файла", 2);
    const stored = join(app.fx.home, "shares", `${ID}.json`);
    const { fx, fake } = app;
    await app.stop();
    app = makeApp({ fx, fake: fake! });
    app.shares.resume();
    port = await app.listen();
    assert.deepEqual(posted(), []);
    assert.equal((await put(1, "b.txt", "b")).body.share!.state, "sent");
    assert.deepEqual(names(), [["Два файла", ["a.txt", "b.txt"]]]);

    const late = "1a7e1a7e1a7e1a7e";
    await put(0, "c.txt", "c", late);
    await app.stop();
    const path = stored.replace(ID, late);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), text: "Третий", total: 1 }));
    app = makeApp({ fx, fake: fake! });
    app.store.addClientFrame(late, "send", "alpha", { t: "ack", clientId: late });
    app.shares.resume();
    assert.deepEqual(names(), [["Два файла", ["a.txt", "b.txt"]], ["Третий", ["c.txt"]]], "accepted, but cut off before it reached the chat");
    await app.stop();
    app = makeApp({ fx, fake: fake! });
    app.shares.resume();
    assert.equal(posted().length, 2);
  });

  test("words alone go at once; an unknown agent, an empty message, a bad id and a part of another agent's share are refused", async () => {
    app = makeApp();
    await boot(app);
    port = await app.listen();
    assert.equal((await say("https://example.com/a", 0)).body.share!.state, "sent");
    assert.deepEqual(names(), [["https://example.com/a", []]]);
    const other = "0ther0ther0ther0";
    assert.deepEqual((await say("x", 0, other, "ghost")).body, { ok: false, error: "No such agent." });
    assert.deepEqual((await say(" ", 0, other)).body, { ok: false, error: "The message is empty." });
    assert.equal((await say("x", 11, other)).status, 400);
    assert.equal((await put(0, "a.txt", "a", "../../x")).status, 400);
    assert.equal((await put(10, "a.txt", "a", other)).status, 400);
    await put(0, "a.txt", "a", other);
    assert.equal((await put(1, "a.txt", "a", other, "beta")).status, 400);
    assert.deepEqual((await call("/api/share?id=n0b0dykn0ws")).body.share, { state: "unknown", files: {} });
    assert.equal((await call("/api/share", { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" })).status, 403);
  });

  test("one that never becomes complete goes away with its files after 7 days", async () => {
    app = makeApp();
    await boot(app);
    port = await app.listen();
    await put(0, "a.txt", "a");
    app.clock.advance(8 * 24 * 60 * 60 * 1000);
    app.files.prune();
    app.shares.prune();
    assert.equal(existsSync(join(app.fx.home, "shares", `${ID}.json`)), false);
    assert.deepEqual(readdirSync(join(app.fx.home, "files")), []);
  });
});
