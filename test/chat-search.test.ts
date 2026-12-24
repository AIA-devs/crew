import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import { historyPage, searchPattern, shownText } from "../server/chatSearch.ts";
import { boot, makeApp, type TestApp } from "./helpers.ts";

type Fixture = { ranges: { query: string; text: string; out: string[] }[]; markdown: { text: string; query: string; found: boolean }[] };
const fixture = JSON.parse(readFileSync(new URL("../ios/CrewKit/Tests/CrewKitTests/Fixtures/chat-search.json", import.meta.url), "utf8")) as Fixture;

describe("what a query matches (the same cases as the Mac app's marks)", () => {
  for (const { query, text, out } of fixture.ranges) {
    test(`${JSON.stringify(query)} in ${JSON.stringify(text)}`, () => {
      const pattern = searchPattern(query);
      assert.deepEqual(pattern ? [...text.matchAll(new RegExp(pattern.source, "giu"))].map((match) => match[0]) : [], out);
    });
  }
  for (const { query, text, found } of fixture.markdown) {
    test(`${JSON.stringify(query)} ${found ? "is" : "is not"} on the screen of ${JSON.stringify(text)}`, () => {
      assert.equal(searchPattern(query)!.test(shownText(text)), found, shownText(text));
    });
  }
});

describe("searching a chat's history", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  async function ask(port: number, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, init);
    return { status: response.status, body: await response.json() };
  }

  test("finds his and the agent's words, transcripts and cards as shown, not notices, other chats or hidden call lines", async () => {
    app = makeApp();
    await boot(app);
    const port = await app.listen();
    const add = (role: "andrei" | "agent" | "system", kind: "text" | "question" | "call" | "notice" | "secret", body: unknown, agent = "alpha") => app.store.addMessage(agent, role, kind, body).id;
    const card = { questionId: "q1", task: "t", question: "Ship it?", context: "The marmot context", options: ["Marmot option"], recommendation: "Yes, ship", ifNoAnswer: "wait", urgent: false };
    const mine = add("andrei", "text", { text: "Где Мармот?", via: "text" });
    const theirs = add("agent", "text", { text: "The **mar**mot is [here](https://x.example/none)", via: "text" });
    const voice = add("andrei", "text", { text: "про marmot голосом", via: "voice" });
    add("agent", "text", { text: "marmot said in a call", via: "call" });
    const call = add("andrei", "call", { callId: "c1", reason: null, transcript: [{ who: "agent", text: "the marmot sleeps" }] });
    add("system", "notice", { text: "marmot notice" });
    add("agent", "text", { text: "marmot elsewhere", via: "text" }, "beta");
    add("agent", "text", { text: "[x](https://x.example/marmot)", via: "text" });
    const open = add("agent", "question", { ...card, status: "open" });
    add("agent", "question", { ...card, questionId: "q2", status: "answered", answer: "no" });
    const answered = add("agent", "question", { ...card, questionId: "q3", status: "answered", answer: "ask the marmot" });
    const agreed = add("agent", "question", { ...card, questionId: "q4", recommendation: "Feed the marmot", status: "answered", answer: "yes" });
    const secret = add("agent", "secret", { requestId: "r", label: "Marmot key", reason: "", status: "saved" });
    add("agent", "secret", { requestId: "r2", label: "Other key", reason: "for the marmot", status: "saved" });
    const found = await ask(port, `/api/chat/search?agent=alpha&q=${encodeURIComponent("marmot")}`);
    assert.deepEqual(found, { status: 200, body: { ok: true, ids: [theirs, voice, call, open, answered, agreed, secret] } });
    assert.deepEqual((await ask(port, `/api/chat/search?agent=alpha&q=${encodeURIComponent("МАРМОТ")}`)).body.ids, [mine]);
    assert.deepEqual((await ask(port, "/api/chat/search?agent=alpha&q=%20")).body.ids, []);
  });

  test("a page of history around, before or after a message says whether more follows on each side", async () => {
    app = makeApp();
    await boot(app);
    const port = await app.listen();
    const ids: number[] = [];
    for (let n = 0; n < 300; n += 1) {
      ids.push(app.store.addMessage("alpha", n % 2 ? "agent" : "andrei", "text", { text: `line ${n}`, via: "text" }).id);
      if (n % 3 === 0) app.store.addMessage("beta", "agent", "text", { text: "other", via: "text" });
      if (n % 5 === 0) app.store.addMessage("alpha", "agent", "text", { text: "spoken", via: "call" });
    }
    const first = app.store.messagesBeside("alpha", "after", 0, 1)[0]!.id;
    const page = async (query: string) => {
      const { body } = await ask(port, `/api/chat/messages?agent=alpha&${query}`);
      return { ids: body.messages.map((message: { id: number }) => message.id), older: body.older, newer: body.newer };
    };
    assert.deepEqual(await page(`around=${ids[100]}`), { ids: ids.slice(71, 131), older: true, newer: true });
    assert.deepEqual(await page(`before=${ids[71]}&limit=10`), { ids: ids.slice(61, 71), older: true, newer: true });
    assert.deepEqual(await page(`after=${ids[130]}&limit=10`), { ids: ids.slice(131, 141), older: true, newer: true });
    assert.deepEqual(await page(`after=${ids[289]}&limit=10`), { ids: ids.slice(290), older: true, newer: false });
    assert.deepEqual(await page(`around=${ids[299]}&limit=4`), { ids: ids.slice(298), older: true, newer: false });
    assert.equal((await page(`before=${first}`)).older, false);
    assert.deepEqual((await page(`before=${first}`)).ids, []);
    const whole: number[] = [];
    for (let after = 0, newer = true; newer; ) {
      const next = historyPage(app.store, "alpha", { after }, 37);
      whole.push(...next.messages.map((message) => message.id));
      newer = next.newer;
      after = whole.at(-1)!;
    }
    assert.deepEqual(whole.filter((id) => id >= ids[0]!), ids, "page after page nothing is left out or repeated");
  });

  test("an unknown agent is a 400, so a 404 always means a server without the search; other sites are refused", async () => {
    app = makeApp();
    await boot(app);
    const port = await app.listen();
    assert.equal((await ask(port, "/api/chat/search?agent=nobody&q=a")).status, 400);
    assert.equal((await ask(port, "/api/chat/messages?agent=alpha")).status, 400);
    assert.equal((await ask(port, "/api/chat/messages?agent=alpha&around=1&after=2")).status, 400);
    assert.equal((await ask(port, "/api/chat/messages?agent=alpha&around=x")).status, 400);
    assert.equal((await ask(port, "/api/chat/search?agent=alpha&q=a", { method: "POST" })).status, 405);
    assert.equal((await ask(port, "/api/chat/search?agent=alpha&q=a", { headers: { origin: "https://evil.example" } })).status, 403);
  });
});
