import { execFile, execFileSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, fstatSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export const VIDEO_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const POSTER_FILE = ".poster.jpg";
export const FRAMES_FILE = ".frames.jpg";
export const SOUND_FILE = ".sound.m4a";
export const POSTER_MAX_SIDE = 960;
export const SHEET_MAX_SIDE = 2000;
const PROBE_TIMEOUT_MS = 20_000;
const RENDER_TIMEOUT_MS = 90_000;
const HDR_TRANSFERS: ReadonlySet<string> = new Set(["smpte2084", "arib-std-b67"]);
const TONEMAP = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,";

export type VideoProbe = { width: number | null; height: number | null; duration: number | null; audio: boolean; hdr: boolean; keyframes?: number[] | null };
export type VideoFrames = { count: number; width: number; height: number; size: number; at: number[] };
export type VideoMedia = { audio: boolean; poster?: boolean; frames?: VideoFrames };
export type Size = { width: number; height: number };
export type Shot = { at: number; seek: number; key: boolean };
export type RenderPlan = {
  hdr: boolean;
  poster: { shot: Shot; size: Size; out: string };
  sheet: { shots: Shot[]; grid: number; tile: Size; size: Size; out: string };
};

export interface VideoTools {
  probe(path: string): Promise<VideoProbe | null>;
  render(path: string, plan: RenderPlan): Promise<void>;
  extractAudio(path: string, out: string, signal: AbortSignal): Promise<void>;
}

function readAt(fd: number, at: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, at);
  return buffer.subarray(0, read);
}

type Box = { type: string; start: number; end: number };

function children(fd: number, start: number, end: number): Box[] {
  const out: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    const head = readAt(fd, at, 16);
    if (head.length < 8) break;
    let length = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    let body = 8;
    if (length === 1) {
      if (head.length < 16) break;
      length = Number(head.readBigUInt64BE(8));
      body = 16;
    } else if (length === 0) {
      length = end - at;
    }
    if (length < body || at + length > end) break;
    out.push({ type, start: at + body, end: at + length });
    at += length;
  }
  return out;
}

const FIRST_BOXES: ReadonlySet<string> = new Set(["ftyp", "moov", "wide", "free", "skip", "mdat"]);

function trackSize(fd: number, tkhd: Box): Size | null {
  const box = readAt(fd, tkhd.start, Math.min(96, tkhd.end - tkhd.start));
  const v1 = box[0] === 1;
  const matrix = v1 ? 52 : 40;
  const size = v1 ? 88 : 76;
  if (box.length < size + 8) return null;
  const a = box.readInt32BE(matrix);
  const b = box.readInt32BE(matrix + 4);
  const width = Math.round(box.readUInt32BE(size) / 65536);
  const height = Math.round(box.readUInt32BE(size + 4) / 65536);
  if (width <= 0 || height <= 0) return null;
  const turned = a === 0 && Math.abs(b) === 0x10000;
  return turned ? { width: height, height: width } : { width, height };
}

function handler(fd: number, trak: Box): string | null {
  const mdia = children(fd, trak.start, trak.end).find((box) => box.type === "mdia");
  const hdlr = mdia ? children(fd, mdia.start, mdia.end).find((box) => box.type === "hdlr") : undefined;
  if (!hdlr || hdlr.end - hdlr.start < 12) return null;
  return readAt(fd, hdlr.start + 8, 4).toString("latin1");
}

const KEYFRAMES_MAX = 100_000;

function keyframes(fd: number, trak: Box): number[] | null {
  const find = (parent: Box | undefined, type: string) => (parent ? children(fd, parent.start, parent.end).find((box) => box.type === type) : undefined);
  const mdia = find(trak, "mdia");
  const mdhd = find(mdia, "mdhd");
  const stbl = find(find(mdia, "minf"), "stbl");
  const stts = find(stbl, "stts");
  const stss = find(stbl, "stss");
  if (!mdhd || !stts || !stss) return null;
  const head = readAt(fd, mdhd.start, 24);
  const scale = head[0] === 1 ? (head.length >= 24 ? head.readUInt32BE(20) : 0) : head.length >= 16 ? head.readUInt32BE(12) : 0;
  const syncCount = readAt(fd, stss.start + 4, 4).readUInt32BE(0);
  const runCount = readAt(fd, stts.start + 4, 4).readUInt32BE(0);
  if (scale <= 0 || syncCount === 0 || syncCount > KEYFRAMES_MAX || runCount > 4 * KEYFRAMES_MAX) return null;
  const sync = readAt(fd, stss.start + 8, syncCount * 4);
  const runs = readAt(fd, stts.start + 8, runCount * 8);
  if (sync.length < syncCount * 4 || runs.length < runCount * 8) return null;
  const out: number[] = [];
  let sample = 1;
  let time = 0;
  let run = 0;
  for (let index = 0; index < syncCount; index += 1) {
    const target = sync.readUInt32BE(index * 4);
    while (run < runCount && sample + runs.readUInt32BE(run * 8) <= target) {
      const samples = runs.readUInt32BE(run * 8);
      time += samples * runs.readUInt32BE(run * 8 + 4);
      sample += samples;
      run += 1;
    }
    if (run >= runCount) break;
    out.push(Math.round(((time + (target - sample) * runs.readUInt32BE(run * 8 + 4)) / scale) * 1000) / 1000);
  }
  return out.length > 0 ? out : null;
}

export function mp4Info(path: string): VideoProbe | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    if (!FIRST_BOXES.has(readAt(fd, 0, 8).toString("latin1", 4, 8))) return null;
    const moov = children(fd, 0, size).find((box) => box.type === "moov");
    if (!moov) return null;
    const boxes = children(fd, moov.start, moov.end);
    let duration: number | null = null;
    const mvhd = boxes.find((box) => box.type === "mvhd");
    if (mvhd) {
      const box = readAt(fd, mvhd.start, 32);
      const v1 = box[0] === 1;
      const scale = box.length >= (v1 ? 24 : 16) ? box.readUInt32BE(v1 ? 20 : 12) : 0;
      const units = v1 ? (box.length >= 32 ? Number(box.readBigUInt64BE(24)) : 0) : box.length >= 20 ? box.readUInt32BE(16) : 0;
      duration = scale > 0 && units > 0 ? Math.round((units / scale) * 1000) / 1000 : null;
    }
    let shown: Size | null = null;
    let keys: number[] | null = null;
    let video = false;
    let audio = false;
    for (const trak of boxes.filter((box) => box.type === "trak")) {
      const kind = handler(fd, trak);
      if (kind === "soun") audio = true;
      if (kind !== "vide" || video) continue;
      video = true;
      const tkhd = children(fd, trak.start, trak.end).find((box) => box.type === "tkhd");
      shown = tkhd ? trackSize(fd, tkhd) : null;
      keys = keyframes(fd, trak);
    }
    if (!video) return null;
    return { width: shown?.width ?? null, height: shown?.height ?? null, duration, audio, hdr: false, keyframes: keys };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

export function fit(size: Size, max: number): Size {
  const scale = Math.min(1, max / Math.max(size.width, size.height));
  return { width: even(size.width * scale), height: even(size.height * scale) };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function framePlan(duration: number | null): { poster: number; frames: number[] } {
  if (!duration || !Number.isFinite(duration) || duration <= 0) return { poster: 0, frames: [0] };
  const count = duration < 1.5 ? 1 : duration < 6 ? 4 : 9;
  return { poster: round(Math.min(1, duration * 0.1)), frames: Array.from({ length: count }, (_, index) => round(((index + 0.5) * duration) / count)) };
}

export function shots(targets: number[], keys: number[] | null | undefined): Shot[] {
  if (!keys || keys.length === 0) return targets.map((at) => ({ at, seek: at, key: false }));
  const out: Shot[] = [];
  let index = 0;
  for (const target of targets) {
    while (index + 1 < keys.length && keys[index + 1]! <= target + 0.001) index += 1;
    const at = keys[index]!;
    if (out.some((shot) => shot.at === at)) continue;
    const next = keys[index + 1];
    out.push({ at, seek: round(next !== undefined ? (at + next) / 2 : at + 0.5), key: true });
  }
  return out;
}

export function renderPlan(probe: VideoProbe, folder: string): RenderPlan | null {
  if (!probe.width || !probe.height) return null;
  const size = { width: probe.width, height: probe.height };
  const times = framePlan(probe.duration);
  const sheet = shots(times.frames, probe.keyframes);
  const grid = Math.ceil(Math.sqrt(sheet.length));
  const tile = fit(size, Math.floor(SHEET_MAX_SIDE / grid));
  return {
    hdr: probe.hdr,
    poster: { shot: shots([times.poster], probe.keyframes)[0]!, size: fit(size, POSTER_MAX_SIDE), out: join(folder, POSTER_FILE) },
    sheet: { shots: sheet, grid, tile, size: { width: tile.width * Math.min(grid, sheet.length), height: tile.height * Math.ceil(sheet.length / grid) }, out: join(folder, FRAMES_FILE) },
  };
}

export function renderArgs(input: string, plan: RenderPlan, tonemap: boolean): string[] {
  const args = ["-v", "error", "-nostdin", "-y"];
  for (const shot of [plan.poster.shot, ...plan.sheet.shots]) {
    if (shot.key) args.push("-noaccurate_seek", "-skip_frame", "nokey");
    args.push("-ss", shot.seek.toFixed(3), "-i", input);
  }
  const tm = tonemap ? TONEMAP : "";
  const { tile, grid, shots: sheet } = plan.sheet;
  const chains = [`[0:v]setpts=PTS-STARTPTS,scale=${plan.poster.size.width}:${plan.poster.size.height},${tm}setsar=1,format=yuvj420p[poster]`];
  sheet.forEach((_, index) => chains.push(`[${index + 1}:v]setpts=PTS-STARTPTS,scale=${tile.width}:${tile.height},${tm}setsar=1,format=yuvj420p[f${index}]`));
  if (sheet.length === 1) {
    chains.push("[f0]null[sheet]");
  } else {
    const layout = sheet.map((_, index) => `${(index % grid) * tile.width}_${Math.floor(index / grid) * tile.height}`).join("|");
    chains.push(`${sheet.map((_, index) => `[f${index}]`).join("")}xstack=inputs=${sheet.length}:layout=${layout}:fill=black[sheet]`);
  }
  args.push("-filter_complex", chains.join(";"));
  args.push("-map", "[poster]", "-frames:v", "1", "-q:v", "4", plan.poster.out);
  args.push("-map", "[sheet]", "-frames:v", "1", "-q:v", "5", plan.sheet.out);
  return args;
}

function run(bin: string, args: string[], timeout: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${bin} failed: ${String(stderr || error.message).trim().split("\n").slice(-3).join(" ")}`));
      else resolve(stdout);
    });
  });
}

type ProbeStream = { codec_type?: string; width?: number; height?: number; sample_aspect_ratio?: string; color_transfer?: string; duration?: string; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[]; disposition?: { attached_pic?: number } };

export function readProbe(json: unknown): VideoProbe | null {
  const data = json as { streams?: ProbeStream[]; format?: { duration?: string } } | null;
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const video = streams.find((stream) => stream.codec_type === "video" && stream.disposition?.attached_pic !== 1);
  if (!video) return null;
  const rotation = video.side_data_list?.find((item) => typeof item.rotation === "number")?.rotation ?? Number(video.tags?.rotate ?? 0);
  const turned = Math.abs(Math.round(rotation)) % 180 === 90;
  let width = Number(video.width) || 0;
  const height = Number(video.height) || 0;
  const ratio = /^(\d+):(\d+)$/.exec(video.sample_aspect_ratio ?? "");
  if (ratio && Number(ratio[1]) > 0 && Number(ratio[2]) > 0 && ratio[1] !== ratio[2]) width = Math.round((width * Number(ratio[1])) / Number(ratio[2]));
  const duration = Number(data?.format?.duration) || Number(video.duration) || null;
  return {
    width: width > 0 && height > 0 ? (turned ? height : width) : null,
    height: width > 0 && height > 0 ? (turned ? width : height) : null,
    duration: duration && duration > 0 ? round(duration) : null,
    audio: streams.some((stream) => stream.codec_type === "audio"),
    hdr: HDR_TRANSFERS.has(video.color_transfer ?? ""),
  };
}

export class FfmpegTools implements VideoTools {
  private readonly ffmpeg: string;
  private readonly ffprobe: string;

  constructor(ffmpeg = "ffmpeg", ffprobe = "ffprobe") {
    this.ffmpeg = ffmpeg;
    this.ffprobe = ffprobe;
  }

  static find(ffmpeg = "ffmpeg", ffprobe = "ffprobe"): FfmpegTools | null {
    try {
      execFileSync(ffmpeg, ["-version"], { stdio: "ignore", timeout: 10_000 });
      execFileSync(ffprobe, ["-version"], { stdio: "ignore", timeout: 10_000 });
      return new FfmpegTools(ffmpeg, ffprobe);
    } catch {
      return null;
    }
  }

  async probe(path: string): Promise<VideoProbe | null> {
    const out = await run(this.ffprobe, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", path], PROBE_TIMEOUT_MS);
    return readProbe(JSON.parse(out));
  }

  async render(path: string, plan: RenderPlan): Promise<void> {
    if (plan.hdr) {
      try {
        await run(this.ffmpeg, renderArgs(path, plan, true), RENDER_TIMEOUT_MS);
        return;
      } catch {}
    }
    await run(this.ffmpeg, renderArgs(path, plan, false), RENDER_TIMEOUT_MS);
  }

  async extractAudio(path: string, out: string, signal: AbortSignal): Promise<void> {
    await run(this.ffmpeg, ["-v", "error", "-nostdin", "-y", "-i", path, "-vn", "-map", "0:a:0", "-ac", "1", "-c:a", "aac", "-b:a", "64k", "-f", "mp4", out], 60 * 60_000, signal);
    chmodSync(out, 0o600);
  }
}

export type DescribedVideo = { width: number | null; height: number | null; duration: number | null; media: VideoMedia; error?: string };

export async function describeVideo(path: string, folder: string, tools: VideoTools | null): Promise<DescribedVideo | null> {
  const index = mp4Info(path);
  let probe: VideoProbe | null = null;
  let error: string | undefined;
  if (tools) {
    try {
      probe = await tools.probe(path);
    } catch (failure) {
      error = (failure as Error).message;
    }
  }
  probe = probe ? { ...probe, keyframes: index?.keyframes ?? null } : index;
  if (!probe) return error ? { width: null, height: null, duration: null, media: { audio: false }, error } : null;
  const media: VideoMedia = { audio: probe.audio };
  const plan = tools ? renderPlan(probe, folder) : null;
  if (tools && plan) {
    try {
      await tools.render(path, plan);
      for (const out of [plan.poster.out, plan.sheet.out]) if (existsSync(out)) chmodSync(out, 0o600);
      if (existsSync(plan.poster.out)) media.poster = true;
      if (existsSync(plan.sheet.out)) {
        media.frames = { count: plan.sheet.shots.length, ...plan.sheet.size, size: statSync(plan.sheet.out).size, at: plan.sheet.shots.map((shot) => shot.at) };
      }
    } catch (failure) {
      error = (failure as Error).message;
      rmSync(plan.poster.out, { force: true });
      rmSync(plan.sheet.out, { force: true });
    }
  }
  return { width: probe.width, height: probe.height, duration: probe.duration, media, ...(error ? { error } : {}) };
}

export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
