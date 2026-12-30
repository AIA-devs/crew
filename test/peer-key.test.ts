import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { inspect } from "node:util";
import { PEER_HEADER, PEER_RATE_MAX, PEER_RATE_MS, PEER_REPLAY_MS, PEER_WINDOW_MS, PeerKey, peerKeyLine, peerSignature, readPeerKey } from "../server/peerKey.ts";
import { tempDir } from "./helpers.ts";

const KEY = Buffer.alloc(32, 7);
const BODY = '{"command":"list"}';

function clock(start = Date.parse("2026-12-17T10:00:00.000Z")) {
  const at = { ms: start };
  return { now: () => at.ms, advance: (ms: number) => (at.ms += ms), at };
}

function keyFile(content: string | Buffer): string {
  const path = join(tempDir(), "peer.key");
  writeFileSync(path, content, { mode: 0o600 });
  return path;
}

describe("the peer key file (CREW_PEER_KEY_FILE)", () => {
  test("at least 32 bytes in base64, whitespace and line breaks around or inside ignored, base64url too", () => {
    const raw = randomBytes(48);
    const read = readPeerKey(keyFile(`${raw.toString("base64").replace(/(.{20})/g, "$1\n")}\n`));
    assert.equal(read.problem, null);
    assert.deepEqual(read.key, raw);
    assert.deepEqual(readPeerKey(keyFile(raw.toString("base64url"))).key, raw);
    assert.deepEqual(readPeerKey(keyFile(` ${KEY.toString("base64")} `)).key, KEY);
  });

  test("missing, empty, too short, not base64, too large or unreadable: no key and the reason in a word, never the content", () => {
    const dir = tempDir();
    assert.deepEqual(readPeerKey(join(dir, "none.key")), { key: null, problem: "missing" });
    assert.deepEqual(readPeerKey(keyFile("")), { key: null, problem: "empty" });
    assert.deepEqual(readPeerKey(keyFile(" \n\t\n")), { key: null, problem: "empty" });
    assert.deepEqual(readPeerKey(keyFile(randomBytes(31).toString("base64"))), { key: null, problem: "too short" });
    assert.deepEqual(readPeerKey(keyFile("this is not a key, it has commas!")), { key: null, problem: "not a key" });
    assert.deepEqual(readPeerKey(keyFile(Buffer.alloc(64 * 1024, 65))), { key: null, problem: "not a key" });
    mkdirSync(join(dir, "folder.key"));
    assert.deepEqual(readPeerKey(join(dir, "folder.key")), { key: null, problem: "unreadable" });
    if (process.getuid?.() !== 0) {
      const locked = keyFile(KEY.toString("base64"));
      chmodSync(locked, 0o000);
      assert.deepEqual(readPeerKey(locked), { key: null, problem: "unreadable" });
      chmodSync(locked, 0o600);
    }
  });

  test("a FIFO or a device in place of the key file is unreadable at once: the start never waits on it", () => {
    const fifo = join(tempDir(), "fifo.key");
    execFileSync("mkfifo", [fifo]);
    const script = `import { readPeerKey } from ${JSON.stringify(new URL("../server/peerKey.ts", import.meta.url).href)}; process.stdout.write(JSON.stringify([readPeerKey(process.argv[1]), readPeerKey("/dev/zero")]));`;
    const run = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script, fifo], { encoding: "utf8", timeout: 5000 });
    assert.equal(run.signal, null, "readPeerKey blocked on the FIFO");
    assert.deepEqual(JSON.parse(run.stdout), [{ key: null, problem: "unreadable" }, { key: null, problem: "unreadable" }]);
  });
});


describe("the key file's mode and the start line", () => {
  test("a key readable by group or others is still used, and says so with its mode; 600 and 400 are quiet", () => {
    for (const [mode, open] of [[0o600, false], [0o400, false], [0o640, true], [0o604, true], [0o644, true]] as const) {
      const file = keyFile(KEY.toString("base64"));
      chmodSync(file, mode);
      const read = readPeerKey(file);
      assert.deepEqual(read.key, KEY, mode.toString(8));
      assert.equal(read.problem, null);
      assert.equal(read.problem === null && read.mode & 0o777, mode);
      assert.equal(peerKeyLine(read, file), open ? `peer key: on, but ${file} is readable by others: chmod 600` : "peer key: on", mode.toString(8));
    }
  });

  test("off says why, in a word, and never the file's content", () => {
    assert.equal(peerKeyLine(readPeerKey(join(tempDir(), "none.key")), "/x/peer.key"), "peer key: off (missing)");
    assert.equal(peerKeyLine(readPeerKey(keyFile(randomBytes(8).toString("base64"))), "/x/peer.key"), "peer key: off (too short)");
  });
});

describe("signing and checking a request between servers", () => {
  const RECEIVER = "Mac";

  test("x-crew-peer is <unix ms>.<nonce>.<hex of HMAC-SHA256(key, ms \\n nonce \\n METHOD \\n path with query \\n receiver in lower case \\n body)>", () => {
    const time = clock();
    const peer = new PeerKey(KEY, { now: time.now });
    const header = peer.sign("post", "/api/admin?x=1", RECEIVER, BODY);
    const match = /^(\d+)\.([0-9a-f]{16})\.([0-9a-f]{64})$/.exec(header);
    assert.ok(match, header);
    assert.equal(Number(match[1]), time.at.ms);
    const expected = createHmac("sha256", KEY).update(`${time.at.ms}\n${match[2]}\nPOST\n/api/admin?x=1\nmac\n${BODY}`).digest("hex");
    assert.equal(match[3], expected);
    assert.equal(peerSignature(KEY, time.at.ms, match[2]!, "POST", "/api/admin?x=1", "MAC", Buffer.from(BODY)), expected);
    assert.equal(PEER_HEADER, "x-crew-peer");
  });

  test("a good signature passes once for the server it was signed for, whatever the case of its name; the same header again is a replay", () => {
    const time = clock();
    const sender = new PeerKey(KEY, { now: time.now });
    const receiver = new PeerKey(KEY, { now: time.now });
    const header = sender.sign("POST", "/api/admin", "MAC", BODY);
    assert.equal(receiver.fresh(header), true);
    assert.equal(receiver.fresh(header), true, "fresh() only looks: it remembers nothing");
    assert.equal(receiver.verify(header, "POST", "/api/admin", "mac", Buffer.from(BODY)), "ok");
    assert.equal(receiver.fresh(header), false);
    assert.equal(receiver.verify(header, "POST", "/api/admin", "mac", BODY), "forbidden");
    time.advance(PEER_REPLAY_MS - 1);
    assert.equal(receiver.verify(header, "POST", "/api/admin", "mac", BODY), "forbidden", "stale long before the memory forgets it");
  });

  test("a request signed for another server, or checked by a server that does not know its own name, is refused", () => {
    const time = clock();
    const sender = new PeerKey(KEY, { now: time.now });
    const receiver = new PeerKey(KEY, { now: time.now });
    const header = sender.sign("POST", "/api/admin", "Box", BODY);
    assert.equal(receiver.verify(header, "POST", "/api/admin", "Lab", BODY), "forbidden");
    assert.equal(receiver.verify(header, "POST", "/api/admin", null, BODY), "forbidden");
    assert.equal(receiver.verify(header, "POST", "/api/admin", "box", BODY), "ok", "none of the failures above used it up");
  });

  test("missing, malformed, the old two-part form, another key, another path, query, method or body, one byte changed: refused", () => {
    const time = clock();
    const sender = new PeerKey(KEY, { now: time.now });
    const receiver = new PeerKey(KEY, { now: time.now });
    const header = sender.sign("POST", "/api/admin", RECEIVER, BODY);
    const [ms, nonce, hex] = header.split(".") as [string, string, string];
    const oldForm = `${ms}.${createHmac("sha256", KEY).update(`${ms}\nPOST\n/api/admin\n${BODY}`).digest("hex")}`;
    for (const bad of [undefined, "", ms, hex, oldForm, `${ms}.${hex}`, `${ms}.${nonce}`, `${ms}.${nonce}.`, `.${nonce}.${hex}`, `${ms}.${nonce.toUpperCase()}.${hex}`, `${ms}.${nonce}.${hex.toUpperCase()}`, `${ms}.${nonce.slice(1)}.${hex}`, `${ms}.${nonce}0.${hex}`, `${ms}.${nonce}.${hex}0`, `${ms}x.${nonce}.${hex}`, `-${ms}.${nonce}.${hex}`, ` ${header}`, `${header}.${hex}`]) {
      assert.equal(receiver.fresh(bad), false, String(bad));
      assert.equal(receiver.verify(bad, "POST", "/api/admin", RECEIVER, BODY), "forbidden", String(bad));
    }
    const other = new PeerKey(Buffer.alloc(32, 8), { now: time.now }).sign("POST", "/api/admin", RECEIVER, BODY);
    assert.equal(receiver.verify(other, "POST", "/api/admin", RECEIVER, BODY), "forbidden");
    assert.equal(receiver.verify(header, "POST", "/api/handoff", RECEIVER, BODY), "forbidden");
    assert.equal(receiver.verify(header, "POST", "/api/admin?again=1", RECEIVER, BODY), "forbidden");
    assert.equal(receiver.verify(header, "PUT", "/api/admin", RECEIVER, BODY), "forbidden");
    assert.equal(receiver.verify(header, "POST", "/api/admin", RECEIVER, BODY.replace("list", "lisT")), "forbidden");
    assert.equal(receiver.verify(header, "POST", "/api/admin", RECEIVER, `${BODY} `), "forbidden");
    const otherNonce = `${ms}.${(nonce[0] === "0" ? "1" : "0") + nonce.slice(1)}.${hex}`;
    assert.equal(receiver.verify(otherNonce, "POST", "/api/admin", RECEIVER, BODY), "forbidden");
    const flipped = `${ms}.${nonce}.${(hex[0] === "0" ? "1" : "0") + hex.slice(1)}`;
    assert.equal(receiver.verify(flipped, "POST", "/api/admin", RECEIVER, BODY), "forbidden");
    assert.equal(receiver.verify(header, "POST", "/api/admin", RECEIVER, BODY), "ok", "none of the failures above used it up");
  });

  test("more than 60 s from the receiver's clock either way is stale; 60 s exactly still passes", () => {
    const time = clock();
    const receiver = new PeerKey(KEY, { now: time.now, startedAt: time.at.ms - 10 * 60_000 });
    const exact = new PeerKey(KEY, { now: () => time.at.ms - PEER_WINDOW_MS }).sign("GET", "/api/directory", RECEIVER, "");
    assert.equal(receiver.verify(exact, "GET", "/api/directory", RECEIVER, ""), "ok");
    const late = new PeerKey(KEY, { now: () => time.at.ms - PEER_WINDOW_MS - 1 }).sign("GET", "/api/directory", RECEIVER, "");
    assert.equal(receiver.fresh(late), false);
    assert.equal(receiver.verify(late, "GET", "/api/directory", RECEIVER, ""), "forbidden");
    const ahead = new PeerKey(KEY, { now: () => time.at.ms + PEER_WINDOW_MS }).sign("GET", "/api/directory", RECEIVER, "");
    assert.equal(receiver.verify(ahead, "GET", "/api/directory", RECEIVER, ""), "ok");
    const early = new PeerKey(KEY, { now: () => time.at.ms + PEER_WINDOW_MS + 1 }).sign("GET", "/api/directory", RECEIVER, "");
    assert.equal(receiver.fresh(early), false);
    assert.equal(receiver.verify(early, "GET", "/api/directory", RECEIVER, ""), "forbidden");
  });

  test("a stamp from before the receiver started is refused, one millisecond before too: a restart forgets nothing it could be replayed with", () => {
    const time = clock();
    const sender = new PeerKey(KEY, { now: time.now });
    const before = sender.sign("GET", "/api/directory", RECEIVER, "");
    time.advance(1);
    const start = time.now();
    const restarted = new PeerKey(KEY, { now: time.now, uptime: () => time.now() - start });
    assert.equal(restarted.fresh(before), false);
    assert.equal(restarted.verify(before, "GET", "/api/directory", RECEIVER, ""), "forbidden");
    assert.equal(restarted.verify(sender.sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, ""), "ok", "stamped at its start exactly");
    const explicit = new PeerKey(KEY, { now: time.now, startedAt: time.at.ms + 1 });
    assert.equal(explicit.verify(sender.sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, ""), "forbidden");
  });

  test("the start is taken as now minus the process's uptime at the check: a wall clock stepped back after the start does not lock the peers out", () => {
    const time = clock();
    let up = 5_000;
    const receiver = new PeerKey(KEY, { now: time.now, uptime: () => up });
    const sender = new PeerKey(KEY, { now: time.now });
    const earlier = new PeerKey(KEY, { now: () => time.now() - 5_001 }).sign("GET", "/api/directory", RECEIVER, "");
    assert.equal(receiver.verify(earlier, "GET", "/api/directory", RECEIVER, ""), "forbidden", "stamped before the start");
    time.advance(-10 * 60_000);
    up += 1_000;
    assert.equal(receiver.verify(sender.sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, ""), "ok");
    assert.ok(new PeerKey(KEY).verify(new PeerKey(KEY).sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, "") === "ok", "the real uptime by default");
  });

  test("two requests in the same millisecond, from one server or from two, differ by their nonce and both pass; the stamp is the plain clock, stepped back too", () => {
    const frozen = () => 1_000_000;
    const one = new PeerKey(KEY, { now: frozen });
    const two = new PeerKey(KEY, { now: frozen });
    const headers = [one.sign("GET", "/api/directory", RECEIVER, ""), one.sign("GET", "/api/directory", RECEIVER, ""), two.sign("GET", "/api/directory", RECEIVER, "")];
    assert.deepEqual(headers.map((header) => header.split(".")[0]), ["1000000", "1000000", "1000000"]);
    assert.equal(new Set(headers).size, 3);
    const receiver = new PeerKey(KEY, { now: frozen, startedAt: 0 });
    assert.deepEqual(headers.map((header) => receiver.verify(header, "GET", "/api/directory", RECEIVER, "")), ["ok", "ok", "ok"]);
    const time = clock();
    const sender = new PeerKey(KEY, { now: time.now });
    sender.sign("GET", "/api/directory", RECEIVER, "");
    time.advance(-2 * 60_000);
    assert.equal(sender.sign("GET", "/api/directory", RECEIVER, "").split(".")[0], String(time.at.ms), "a clock stepped back is followed, not outrun");
  });

  test("at most 600 verified requests a minute for all senders together: the next one is busy, and the memory never holds more than two minutes of them", () => {
    assert.deepEqual([PEER_RATE_MAX, PEER_RATE_MS], [600, 60_000]);
    const time = clock();
    const receiver = new PeerKey(KEY, { now: time.now });
    const senders = [new PeerKey(KEY, { now: time.now }), new PeerKey(KEY, { now: time.now })];
    const verdicts = Array.from({ length: 601 }, (_, n) => receiver.verify(senders[n % 2]!.sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, ""));
    assert.equal(verdicts.filter((verdict) => verdict === "ok").length, 600);
    assert.equal(verdicts.at(-1), "busy");
    assert.equal(receiver.verify(`${time.at.ms}.${"0".repeat(16)}.${"0".repeat(64)}`, "GET", "/api/directory", RECEIVER, ""), "forbidden", "a bad signature is forbidden, not busy");
    assert.equal(receiver.size, 600);
    time.advance(PEER_RATE_MS);
    assert.equal(receiver.verify(senders[0]!.sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, ""), "ok");
    for (let n = 0; n < 5000; n += 1) receiver.verify(senders[0]!.sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, "");
    assert.ok(receiver.size <= 2 * PEER_RATE_MAX, String(receiver.size));
    time.advance(PEER_REPLAY_MS + 1);
    receiver.verify(senders[0]!.sign("GET", "/api/directory", RECEIVER, ""), "GET", "/api/directory", RECEIVER, "");
    assert.equal(receiver.size, 1);
  });

  test("the key is in a private field: JSON.stringify and util.inspect of the PeerKey show nothing of it", () => {
    const key = randomBytes(32);
    const peer = new PeerKey(key, { now: () => 1 });
    peer.sign("GET", "/api/directory", RECEIVER, "");
    const shown = `${JSON.stringify(peer)}\n${inspect(peer, { showHidden: true, depth: 10 })}\n${String(peer)}`;
    for (const form of [key.toString("base64"), key.toString("base64url"), key.toString("hex"), JSON.stringify([...key]).slice(1, 40), key.toString("latin1")]) assert.equal(shown.includes(form), false, form);
  });
});
