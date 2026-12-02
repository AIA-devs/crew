import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { attachmentLabel, audioDuration, isAudio, nativeImages, normalizeMime, safeName, sniffImage } from "../server/files.ts";
import { m4a, makeApp, png, type TestApp } from "./helpers.ts";

function wav(seconds: number): Buffer {
  const rate = 16_000;
  const data = Buffer.alloc(seconds * rate * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

function jpeg(width: number, height: number, orientation: number | null): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  if (orientation !== null) {
    const tiff = Buffer.alloc(8 + 2 + 12 + 4);
    tiff.write("MM", 0, "latin1");
    tiff.writeUInt16BE(42, 2);
    tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8);
    tiff.writeUInt16BE(0x0112, 10);
    tiff.writeUInt16BE(3, 12);
    tiff.writeUInt32BE(1, 14);
    tiff.writeUInt16BE(orientation, 18);
    const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
    const head = Buffer.from([0xff, 0xe1, 0, 0]);
    head.writeUInt16BE(exif.length + 2, 2);
    parts.push(head, exif);
  }
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  parts.push(sof, Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

describe("file helpers", () => {
  test("sniffImage reads type and size of PNG, GIF, WebP and JPEG, with EXIF rotation, and nothing else", () => {
    assert.deepEqual(sniffImage(png(1920, 1080)), { mime: "image/png", width: 1920, height: 1080 });
    const gif = Buffer.from("GIF89a\x40\x01\xf0\x00\x00\x00", "latin1");
    assert.deepEqual(sniffImage(gif), { mime: "image/gif", width: 320, height: 240 });
    const vp8x = Buffer.alloc(30);
    vp8x.write("RIFF", 0, "latin1");
    vp8x.write("WEBPVP8X", 8, "latin1");
    vp8x.writeUIntLE(799, 24, 3);
    vp8x.writeUIntLE(599, 27, 3);
    assert.deepEqual(sniffImage(vp8x), { mime: "image/webp", width: 800, height: 600 });
    const vp8l = Buffer.alloc(25);
    vp8l.write("RIFF", 0, "latin1");
    vp8l.write("WEBPVP8L", 8, "latin1");
    vp8l.writeUInt32LE(((100 - 1) << 14) | (200 - 1), 21);
    assert.deepEqual(sniffImage(vp8l), { mime: "image/webp", width: 200, height: 100 });
    assert.deepEqual(sniffImage(jpeg(4032, 3024, null)), { mime: "image/jpeg", width: 4032, height: 3024 });
    assert.deepEqual(sniffImage(jpeg(4032, 3024, 6)), { mime: "image/jpeg", width: 3024, height: 4032 }, "an iPhone photo taken upright");
    assert.equal(sniffImage(Buffer.from("%PDF-1.7\n")), null);
    assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff])), null);
  });

  test("names are made safe for a path on disk and keep their extension; types come from the header or the extension", () => {
    assert.equal(safeName("Снимок экрана 2026-12-01 в 10.14.03.png", "image/png"), "Снимок экрана 2026-12-01 в 10.14.03.png");
    assert.equal(safeName("../../etc/passwd", "text/plain"), "passwd");
    assert.equal(safeName("C:\\Users\\a\\report?.pdf", "application/pdf"), "report_.pdf");
    assert.equal(safeName("..", "image/png"), "file.png");
    assert.equal(safeName("", "application/zip"), "file");
    assert.equal(safeName(`${"a".repeat(300)}.log`, "text/plain").length, 120);
    const wide = safeName(`${"漢".repeat(100)}.png`, "image/png");
    assert.ok(Buffer.byteLength(wide) <= 200, `${Buffer.byteLength(wide)} bytes`);
    assert.ok(wide.endsWith("漢.png"));
    assert.ok(safeName(`${"a".repeat(300)}.log`, "text/plain").endsWith(".log"));
    assert.equal(normalizeMime("Image/PNG; charset=binary", "x"), "image/png");
    assert.equal(normalizeMime("", "notes.md"), "text/markdown");
    assert.equal(normalizeMime("application/octet-stream", "build.log"), "text/plain");
    assert.equal(normalizeMime(null, "blob"), "application/octet-stream");
  });

  test("recordings are known by their type or extension; their length comes from the M4A or WAV header wherever the index sits", () => {
    assert.equal(isAudio("audio/x-m4a", "x"), true);
    assert.equal(isAudio("", "Новая запись.M4A"), true);
    assert.equal(isAudio("application/octet-stream", "talk.mp3"), true);
    assert.equal(isAudio("video/mp4", "clip.mp4"), false);
    assert.equal(isAudio(null, "notes.txt"), false);
    assert.equal(normalizeMime("", "memo.m4a"), "audio/mp4");
    const dir = mkdtempSync(join(tmpdir(), "crew-audio-"));
    try {
      const write = (name: string, bytes: Buffer) => {
        const path = join(dir, name);
        writeFileSync(path, bytes);
        return path;
      };
      assert.equal(audioDuration(write("a.m4a", m4a(2832.25))), 2832.25);
      assert.equal(audioDuration(write("b.m4a", m4a(61, "речь", { moovLast: true }))), 61);
      assert.equal(audioDuration(write("c.wav", wav(2))), 2);
      assert.equal(audioDuration(write("d.mp3", Buffer.from("ID3 not parsed"))), null);
      assert.equal(audioDuration(write("e.m4a", m4a(10).subarray(0, 30))), null);
      assert.equal(audioDuration(join(dir, "missing.m4a")), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("labels and the images T3 can take directly", () => {
    assert.equal(attachmentLabel([{ name: "a.png", mime: "image/png" }]), "Image");
    assert.equal(attachmentLabel([{ name: "a.png", mime: "image/png" }, { name: "b.jpg", mime: "image/jpeg" }]), "2 images");
    assert.equal(attachmentLabel([{ name: "report.pdf", mime: "application/pdf" }, { name: "a.png", mime: "image/png" }]), "report.pdf and 1 more");
    const files = [
      { id: "f1", name: "a.png", mime: "image/png", size: 1000, width: 2000, height: 1200, path: "/x/a.png" },
      { id: "f2", name: "big.png", mime: "image/png", size: 6 * 1024 * 1024, width: 2000, height: 1200, path: "/x/big.png" },
      { id: "f3", name: "wide.png", mime: "image/png", size: 1000, width: 2400, height: 100, path: "/x/wide.png" },
      { id: "f6", name: "heavy.png", mime: "image/png", size: 4 * 1024 * 1024, width: 1600, height: 1000, path: "/x/heavy.png" },
      { id: "f4", name: "photo.heic", mime: "image/heic", size: 1000, path: "/x/photo.heic" },
      { id: "f5", name: "r.pdf", mime: "application/pdf", size: 1000, path: "/x/r.pdf" },
    ];
    assert.deepEqual(nativeImages(files).map((file) => file.id), ["f1"]);
    assert.deepEqual(nativeImages(undefined), []);
  });
});

describe("file store", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("saves under CREW_HOME/files/<id>/<name>, checks images by their bytes, and prunes only uploads never sent after a week", () => {
    app = makeApp();
    const shot = app.files.save("alpha", "shot.png", "image/png", png(800, 600));
    assert.match(shot.id, /^f[0-9a-f]{20}$/);
    assert.deepEqual({ ...shot, id: "" }, { id: "", name: "shot.png", mime: "image/png", size: 33, width: 800, height: 600 });
    const path = app.files.pathOf(shot);
    assert.equal(path, join(app.fx.home, "files", shot.id, "shot.png"));
    assert.deepEqual(readFileSync(path), png(800, 600));
    const fake = app.files.save("alpha", "fake.png", "image/png", Buffer.from("not a picture"));
    assert.equal(fake.mime, "application/octet-stream", "bytes that are not the image they claim are not served as one");
    assert.equal(fake.width, undefined);
    const used = app.files.save("alpha", "used.txt", "text/plain", Buffer.from("log"));
    app.files.attach([used], 1);
    app.clock.advance(7 * 24 * 3600_000 - 3600_000);
    assert.equal(app.files.prune(), 0);
    app.clock.advance(2 * 3600_000);
    assert.equal(app.files.prune(), 2);
    assert.equal(existsSync(path), false);
    assert.equal(app.files.get(shot.id), null);
    assert.equal(app.files.get(used.id)?.messageId, 1);
    assert.equal(app.files.get("../etc"), null);
    const partial = (id: string, ageMs: number) => {
      mkdirSync(join(app.fx.home, "files", id), { recursive: true });
      const part = join(app.fx.home, "files", id, ".upload");
      writeFileSync(part, "half a recording");
      const at = new Date(app.clock.now().getTime() - ageMs);
      utimesSync(part, at, at);
      return join(app.fx.home, "files", id);
    };
    const cut = partial("f00000000000000000001", 2 * 24 * 3600_000);
    const running = partial("f00000000000000000002", 60_000);
    assert.equal(app.files.prune(), 1, "an upload cut off by a restart is removed after a day");
    assert.equal(existsSync(cut), false);
    assert.equal(existsSync(running), true);
    assert.equal(existsSync(app.files.pathOf(used)), true);
  });

  test("claim takes the agent's own uploads only, at most ten", () => {
    app = makeApp();
    const mine = app.files.save("alpha", "a.txt", "text/plain", Buffer.from("a"));
    const theirs = app.files.save("beta", "b.txt", "text/plain", Buffer.from("b"));
    const claimed = app.files.claim("alpha", [mine.id, mine.id]);
    assert.ok(Array.isArray(claimed));
    assert.deepEqual(claimed.map((file) => file.path), [app.files.pathOf(mine)]);
    assert.deepEqual(app.files.claim("alpha", undefined), []);
    assert.deepEqual(app.files.claim("alpha", [theirs.id]), { error: "An attachment wasn’t found. Attach it again." });
    assert.deepEqual(app.files.claim("alpha", "nope"), { error: "An attachment wasn’t found. Attach it again." });
    const many = Array.from({ length: 11 }, (_, index) => app.files.save("alpha", `${index}.txt`, "text/plain", Buffer.from("x")).id);
    assert.deepEqual(app.files.claim("alpha", many), { error: "At most 10 attachments per message." });
  });
});
