import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, test } from "node:test";
import { attachmentLabel, isAudio, isVideo, nativeImages, sniffImage, videoLine } from "../server/files.ts";
import { describeVideo, FfmpegTools, fit, framePlan, mp4Info, readProbe, renderArgs, renderPlan, type RenderPlan, shots, type VideoTools } from "../server/video.ts";
import { boot, m4a, makeApp, sentTo, type TestApp } from "./helpers.ts";

const CLIP = resolve(import.meta.dirname, "fixtures/video/clip.mp4");
const TURNED = resolve(import.meta.dirname, "fixtures/video/portrait.mov");
const ffmpeg = FfmpegTools.find();

class FakeTools implements VideoTools {
  renders: RenderPlan[] = [];
  extracted: string[] = [];
  speech: string;
  soundFails = false;

  constructor(speech = "") {
    this.speech = speech;
  }

  async probe(path: string) {
    return mp4Info(path);
  }

  async render(_path: string, plan: RenderPlan) {
    this.renders.push(plan);
    writeFileSync(plan.poster.out, "poster");
    writeFileSync(plan.sheet.out, "frames");
  }

  async extractAudio(path: string, out: string) {
    this.extracted.push(path);
    if (this.soundFails) throw new Error("Stream map '0:a:0' matches no streams.");
    writeFileSync(out, m4a(4, this.speech));
  }
}

function upload(port: number, query: string, body: Buffer | null, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: "POST", path: `/api/files?${query}`, headers }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(text) }));
    });
    req.on("error", reject);
    if (body) req.end(body);
    else req.write(Buffer.alloc(1024));
  });
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = "GET"): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers, method }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("video helpers", () => {
  test("videos are known by their type or extension; audio types and extensions stay recordings", () => {
    assert.equal(isVideo("video/quicktime", "IMG_0042.MOV"), true);
    assert.equal(isVideo("", "screen.mov"), true);
    assert.equal(isVideo("application/octet-stream", "clip.webm"), true);
    assert.equal(isVideo("video/mp4", "x"), true);
    assert.equal(isVideo("audio/mp4", "clip.mp4"), false);
    assert.equal(isVideo("", "memo.m4a"), false);
    assert.equal(isAudio("video/mp4", "clip.mp4"), false);
    assert.equal(isVideo("image/gif", "loop.gif"), false);
    assert.equal(attachmentLabel([{ name: "a.mov", mime: "video/quicktime" }]), "Video");
    assert.equal(attachmentLabel([{ name: "a.mov", mime: "video/quicktime" }, { name: "b.mp4", mime: "video/mp4" }]), "2 videos");
    assert.equal(attachmentLabel([{ name: "a.mov", mime: "video/quicktime" }, { name: "b.png", mime: "image/png" }]), "a.mov and 1 more");
  });

  test("the MP4 and MOV header gives the shown size after rotation, the length, the sound and the keyframes", () => {
    assert.deepEqual(mp4Info(CLIP), { width: 480, height: 270, duration: 4, audio: true, hdr: false, keyframes: [0, 1, 2, 3] });
    assert.deepEqual(mp4Info(TURNED), { width: 270, height: 480, duration: 4, audio: false, hdr: false, keyframes: [0, 1, 2, 3] });
    assert.equal(mp4Info(join(import.meta.dirname, "video.test.ts")), null);
    assert.equal(mp4Info(join(import.meta.dirname, "missing.mp4")), null);
  });

  test("an ffprobe answer is read with its rotation, pixel shape, sound and HDR; one without a picture is no video", () => {
    const portrait = readProbe({
      streams: [
        { codec_type: "video", width: 3840, height: 2160, color_transfer: "arib-std-b67", side_data_list: [{ rotation: -90 }] },
        { codec_type: "audio" },
      ],
      format: { duration: "61.4339" },
    });
    assert.deepEqual(portrait, { width: 2160, height: 3840, duration: 61.434, audio: true, hdr: true });
    assert.deepEqual(readProbe({ streams: [{ codec_type: "video", width: 720, height: 480, sample_aspect_ratio: "32:27", tags: { rotate: "180" } }], format: {} }), { width: 853, height: 480, duration: null, audio: false, hdr: false });
    assert.equal(readProbe({ streams: [{ codec_type: "audio" }, { codec_type: "video", width: 600, height: 600, disposition: { attached_pic: 1 } }] }), null, "cover art is not a video");
    assert.equal(readProbe(null), null);
  });

  test("one, four or nine frames spread over the video, taken at the keyframe before each without repeats; the poster within the first second", () => {
    assert.deepEqual(framePlan(0.8), { poster: 0.08, frames: [0.4] });
    assert.deepEqual(framePlan(4), { poster: 0.4, frames: [0.5, 1.5, 2.5, 3.5] });
    assert.deepEqual(framePlan(72), { poster: 1, frames: [4, 12, 20, 28, 36, 44, 52, 60, 68] });
    assert.deepEqual(framePlan(null), { poster: 0, frames: [0] });
    assert.deepEqual(shots([0.5, 1.5, 2.5, 3.5], [0, 1, 2, 3]), [
      { at: 0, seek: 0.5, key: true },
      { at: 1, seek: 1.5, key: true },
      { at: 2, seek: 2.5, key: true },
      { at: 3, seek: 3.5, key: true },
    ]);
    assert.deepEqual(
      shots([4, 12, 20], [0, 8.3, 16.6]).map((shot) => shot.at),
      [0, 8.3, 16.6],
    );
    assert.deepEqual(shots([1, 2, 3], [0, 10]), [{ at: 0, seek: 5, key: true }], "sparse keyframes give fewer frames, not the same one twice");
    assert.deepEqual(shots([2.5], null), [{ at: 2.5, seek: 2.5, key: false }], "without an index the seek is exact");
    assert.deepEqual(fit({ width: 3840, height: 2160 }, 960), { width: 960, height: 540 });
    assert.deepEqual(fit({ width: 270, height: 480 }, 960), { width: 270, height: 480 }, "never enlarged");
    assert.deepEqual(fit({ width: 1919, height: 1081 }, 666), { width: 666, height: 376 });
  });

  test("the sheet is a grid of tiles at most 2000 px across; keyframe inputs decode one frame; HDR is tone-mapped only when asked", () => {
    const plan = renderPlan({ width: 3840, height: 2160, duration: 20, audio: true, hdr: true, keyframes: [0, 8.333, 16.667] }, "/f")!;
    assert.deepEqual(plan.poster, { shot: { at: 0, seek: 4.167, key: true }, size: { width: 960, height: 540 }, out: "/f/.poster.jpg" });
    assert.deepEqual({ ...plan.sheet, shots: plan.sheet.shots.length }, { shots: 3, grid: 2, tile: { width: 1000, height: 562 }, size: { width: 2000, height: 1124 }, out: "/f/.frames.jpg" });
    const args = renderArgs("/v.mov", plan, false);
    assert.deepEqual(args.slice(0, 12), ["-v", "error", "-nostdin", "-y", "-noaccurate_seek", "-skip_frame", "nokey", "-ss", "4.167", "-i", "/v.mov", "-noaccurate_seek"]);
    const graph = args[args.indexOf("-filter_complex") + 1]!;
    assert.match(graph, /\[f0\]\[f1\]\[f2\]xstack=inputs=3:layout=0_0\|1000_0\|0_562:fill=black\[sheet\]$/);
    assert.doesNotMatch(graph, /tonemap/);
    assert.match(renderArgs("/v.mov", plan, true).join(" "), /tonemap=hable/);
    const nine = renderPlan({ width: 1080, height: 1920, duration: 72, audio: false, hdr: false, keyframes: null }, "/f")!;
    assert.deepEqual([nine.sheet.grid, nine.sheet.tile, nine.sheet.size], [3, { width: 374, height: 666 }, { width: 1122, height: 1998 }]);
    assert.equal(renderArgs("/v.mp4", nine, false).includes("-noaccurate_seek"), false);
    assert.equal(renderPlan({ width: null, height: null, duration: 3, audio: false, hdr: false }, "/f"), null);
  });

  test("a video nobody can read gets no facts, not a false 'no sound'; one ffprobe cannot read still gets them from the header", async () => {
    const failing: VideoTools = {
      probe: async () => {
        throw new Error("ffprobe failed: Invalid data found when processing input");
      },
      render: async () => {},
      extractAudio: async () => {},
    };
    assert.deepEqual(await describeVideo(join(import.meta.dirname, "video.test.ts"), "/nowhere", failing), { width: null, height: null, duration: null, media: null, error: "ffprobe failed: Invalid data found when processing input" });
    const header = await describeVideo(TURNED, "/nowhere", failing);
    assert.deepEqual([header!.width, header!.height, header!.media], [270, 480, { audio: false }]);
    assert.equal(videoLine({ id: "f1", name: "x.mov", mime: "video/quicktime", size: 1, path: "/x" }), null);
  });

  test("the frame sheet reaches the agent as a picture next to the video", () => {
    const video = { id: "f1", name: "clip.mp4", mime: "video/mp4", size: 9_000_000, path: "/x/clip.mp4", frames: { path: "/x/.frames.jpg", mime: "image/jpeg" as const, size: 120_000, width: 1998, height: 1122, count: 9, at: [] } };
    assert.deepEqual(
      nativeImages([video]).map((file) => [file.path, file.name]),
      [["/x/.frames.jpg", "clip.mp4.frames.jpg"]],
    );
  });

  test("with ffmpeg the poster and the sheet are made at the shown size, turned as the video is shown", { skip: !ffmpeg }, async () => {
    const app = makeApp();
    try {
      const folder = join(app.fx.home, "made");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(folder, { recursive: true });
      const landscape = await describeVideo(CLIP, folder, ffmpeg);
      assert.deepEqual(landscape, { width: 480, height: 270, duration: 4, media: { audio: true, poster: true, frames: { count: 4, width: 960, height: 540, size: landscape!.media!.frames!.size, at: [0, 1, 2, 3] } } });
      assert.deepEqual(sniffImage(readFileSync(join(folder, ".poster.jpg"))), { mime: "image/jpeg", width: 480, height: 270 });
      assert.deepEqual(sniffImage(readFileSync(join(folder, ".frames.jpg"))), { mime: "image/jpeg", width: 960, height: 540 });
      const portrait = await describeVideo(TURNED, folder, ffmpeg);
      assert.deepEqual([portrait!.width, portrait!.height, portrait!.media!.audio], [270, 480, false]);
      assert.deepEqual(sniffImage(readFileSync(join(folder, ".poster.jpg"))), { mime: "image/jpeg", width: 270, height: 480 });
      assert.deepEqual(sniffImage(readFileSync(join(folder, ".frames.jpg"))), { mime: "image/jpeg", width: 540, height: 960 });
      const sound = join(folder, "sound.m4a");
      await ffmpeg!.extractAudio(CLIP, sound, AbortSignal.timeout(60_000));
      assert.deepEqual(mp4Info(sound), null, "the sound has no picture");
      assert.ok(readFileSync(sound).length > 1000);
    } finally {
      await app.cleanup();
    }
  });
});

describe("video uploads and delivery", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("POST /api/files takes a video up to 2 GB to disk, reads its size and length and answers with its poster; GET /files serves ranges and the poster", async () => {
    const tools = new FakeTools();
    app = makeApp({ overrides: { videoTools: tools } });
    const port = await app.listen();
    const bytes = readFileSync(CLIP);
    const ok = await upload(port, `agent=alpha&name=${encodeURIComponent("Видео 2026-12-15.mp4")}`, bytes, { "content-type": "video/mp4" });
    assert.equal(ok.status, 200);
    const file = ok.json.file;
    assert.deepEqual({ ...file, id: "" }, { id: "", name: "Видео 2026-12-15.mp4", mime: "video/mp4", size: bytes.length, width: 480, height: 270, duration: 4, poster: true });
    assert.equal(tools.renders.length, 1);
    assert.deepEqual(app.files.get(file.id)!.media, { audio: true, poster: true, frames: { count: 4, width: 960, height: 540, size: 6, at: [0, 1, 2, 3] } });
    const whole = await get(port, `/files/${file.id}`);
    assert.deepEqual([whole.status, whole.headers["content-type"], whole.headers["content-disposition"], whole.headers["accept-ranges"]], [200, "video/mp4", `inline; filename*=UTF-8''${encodeURIComponent("Видео 2026-12-15.mp4")}`, "bytes"]);
    assert.deepEqual(whole.body, bytes);
    const head = await get(port, `/files/${file.id}`, { range: "bytes=0-7" });
    assert.deepEqual([head.status, head.headers["content-range"], head.body.toString("latin1", 4, 8)], [206, `bytes 0-7/${bytes.length}`, "ftyp"]);
    const tail = await get(port, `/files/${file.id}/clip.mp4`, { range: "bytes=-16" });
    assert.deepEqual([tail.status, tail.body], [206, bytes.subarray(bytes.length - 16)]);
    assert.equal((await get(port, `/files/${file.id}`, { range: `bytes=${bytes.length}-` })).status, 416);
    assert.equal((await get(port, `/files/${file.id}`, { "if-none-match": String(whole.headers.etag) })).status, 304);
    const sized = await get(port, `/files/${file.id}`, { range: "bytes=0-1" }, "HEAD");
    assert.deepEqual([sized.status, sized.headers["content-length"], sized.body.length], [206, "2", 0]);
    const poster = await get(port, `/files/${file.id}?poster=1`);
    assert.deepEqual([poster.status, poster.headers["content-type"], poster.body.toString()], [200, "image/jpeg", "poster"]);
    const text = app.files.save("alpha", "a.txt", "text/plain", Buffer.from("a"));
    assert.equal((await get(port, `/files/${text.id}?poster=1`)).status, 404);

    const unread = Buffer.alloc(26 * 1024 * 1024);
    const big = await upload(port, "agent=alpha&name=screen.mov", unread);
    assert.equal(big.status, 200, "a video over 25 MB is taken");
    assert.deepEqual({ ...big.json.file, id: "" }, { id: "", name: "screen.mov", mime: "video/quicktime", size: unread.length });
    const refused = await upload(port, "agent=alpha&name=long.mov", null, { "content-type": "video/quicktime", "content-length": String(2 * 1024 * 1024 * 1024 + 1) });
    assert.deepEqual([refused.status, refused.json], [413, { ok: false, error: "The video is larger than 2 GB." }]);
    const described = app.store.events("video-described").map((event) => event.detail as { poster: boolean; frames: number });
    assert.deepEqual(described.map((detail) => [detail.poster, detail.frames]).sort(), [[false, 0], [true, 4]]);
  });

  test("the agent gets the video's path, a line with its length, size and frames, the frame sheet as a picture, and the transcript of its sound; Andrei's message waits for it", async () => {
    const tools = new FakeTools("[wait 300] Кнопка не нажимается | Да, вижу");
    app = makeApp({ overrides: { videoTools: tools } });
    const { alpha } = await boot(app);
    const save = async (path: string, name: string, mime: string) => {
      const saved = await app.files.saveStream("alpha", name, mime, (async function* () {
        yield readFileSync(path);
      })(), 2 * 1024 * 1024 * 1024);
      assert.ok(typeof saved === "object");
      return saved;
    };
    const clip = await save(CLIP, "clip.mp4", "video/mp4");
    const before = sentTo(app, alpha).length;
    await app.actions.intake({ t: "send", agentId: "alpha", text: "Смотри", clientId: "v-1", attachments: [clip.id] }).run();
    const posted = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.deepEqual({ ...posted.body.attachments[0], id: "" }, { id: "", name: "clip.mp4", mime: "video/mp4", size: clip.size, width: 480, height: 270, duration: 4, poster: true, transcript: { state: "pending" } }, "the chat gets no paths");
    assert.equal(sentTo(app, alpha).length, before, "held while its sound is transcribed");
    await app.transcripts.idle();
    await app.agents.kick("alpha");
    const done = app.store.message(posted.id)!.body.attachments[0];
    assert.deepEqual({ ...done.transcript, id: "" }, { state: "done", id: "", name: "clip.transcript.md", words: 5, language: "ru", speakers: 2, duration: 2.5 });
    assert.equal(done.poster, true, "the poster stays when the transcript is filled in");
    const transcript = app.files.pathOf({ id: done.transcript.id, name: done.transcript.name });
    const frames = app.files.framesOf(clip);
    assert.equal(
      sentTo(app, alpha).at(-1),
      `[Andrei · text]\n(attached: ${app.files.pathOf(clip)})\n(transcript of clip.mp4: ${transcript} · 4 s · Russian · 2 speakers · 5 words)\n(video clip.mp4: 0:04 · 480×270 · with sound · 4 frames at 0:00, 0:01, 0:02, 0:03 in one picture, left to right, then down: ${frames})\nСмотри`,
    );
    assert.deepEqual(app.fake.images.at(-1)!.images.map((image) => [image.path, image.mime]), [[frames, "image/jpeg"]]);
    assert.deepEqual(tools.extracted, [app.files.pathOf(clip)]);
    assert.equal(existsSync(app.files.soundOf(clip)), false, "the sound taken out for the transcriber is not kept");

    app.fake.reply(alpha, "[[topic: t]]\nок");
    const turned = await save(TURNED, "portrait.mov", "video/quicktime");
    await app.actions.intake({ t: "send", agentId: "alpha", text: "", clientId: "v-2", attachments: [turned.id] }).run();
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${app.files.pathOf(turned)})\n(video portrait.mov: 0:04 · 270×480 · no sound · 4 frames at 0:00, 0:01, 0:02, 0:03 in one picture, left to right, then down: ${app.files.framesOf(turned)})`, "a video without sound goes at once");
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!.body.attachments[0].transcript, undefined);

    app.fake.reply(alpha, "[[topic: t]]\nок");
    tools.soundFails = true;
    const broken = await save(CLIP, "broken.mp4", "video/mp4");
    await app.actions.intake({ t: "send", agentId: "alpha", text: "", clientId: "v-3", attachments: [broken.id] }).run();
    await app.transcripts.idle();
    await app.agents.kick("alpha");
    assert.match(sentTo(app, alpha).at(-1)!, /\n\(no transcript of broken\.mp4: Crew couldn’t take the sound out of this video\.\)\n\(video broken\.mp4: /);
  });

  test("without ffmpeg a video still has its size and length from the header, and goes without poster, frames or transcript", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const saved = await app.files.saveStream("alpha", "clip.mp4", "video/mp4", (async function* () {
      yield readFileSync(CLIP);
    })(), 2 * 1024 * 1024 * 1024);
    assert.ok(typeof saved === "object");
    assert.deepEqual({ ...saved, id: "" }, { id: "", name: "clip.mp4", mime: "video/mp4", size: readFileSync(CLIP).length, width: 480, height: 270, duration: 4 });
    const images = app.fake.images.length;
    await app.actions.intake({ t: "send", agentId: "alpha", text: "вот", clientId: "n-1", attachments: [saved.id] }).run();
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${app.files.pathOf(saved)})\n(video clip.mp4: 0:04 · 480×270 · with sound)\nвот`);
    assert.equal(app.fake.images.length, images);
  });
});
