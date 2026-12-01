import { audioContextClass } from "./context.ts";
import { Downsampler } from "./downsampler.ts";
import { tapWithScriptProcessor, tapWithWorklet, type FrameTap } from "./frames.ts";
import { closeMicrophone, openMicrophone } from "./microphone.ts";
import { SpeechPipeline } from "./pipeline.ts";
import { echoGuard } from "./playback.ts";
import { loadSilero } from "./silero.ts";
import { encodeWav } from "./wav.ts";

export type Stall = "permission" | "opening" | "suspended" | "silent" | "no-audio";
export type CallAudioOptions = {
  onUtterance(wav: ArrayBuffer): void;
  onSpeechStart(): void;
  onLevel?(level: number): void;
  onDiag?(event: string, detail: string): void;
  onStall?(reason: Stall, leftMs: number | null): void;
  signal?: AbortSignal;
};
export type CallAudio = { stop(): void; setMuted(muted: boolean): void };

const WATCH_MS = 250;
const STALL_MS = 2500;
const NO_AUDIO_MS = 8000;
const LEVEL_REPORT_MS = 8000;
const SLOW_VAD_MS = [5000, 15000, 30000, 60000];
const VAD_RETRY_MS = 5000;
const ECHO_HOLD_MS = 300;

export class NoAudioError extends Error {
  constructor() {
    super("The microphone delivers no audio");
    this.name = "NoAudioError";
  }
}

export function prewarmCallAudio(): Promise<void> {
  return loadSilero().promise.then(
    () => undefined,
    () => undefined,
  );
}

function level(frame: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < frame.length; index += 1) {
    const sample = frame[index] ?? 0;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / Math.max(1, frame.length));
  return Math.min(1, Math.sqrt(rms * 4));
}

async function permissionState(): Promise<string> {
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return status.state;
  } catch {
    return "unknown";
  }
}

function errorDetail(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

class CallCapture {
  readonly started: Promise<CallAudio>;
  private resolveStart!: (audio: CallAudio) => void;
  private rejectStart!: (error: unknown) => void;
  private settled = false;
  private readonly startedAt = performance.now();
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private tap: FrameTap | null = null;
  private downsampler: Downsampler | null = null;
  private readonly pipeline: SpeechPipeline;
  private queue: Promise<void> = Promise.resolve();
  private backlog = 0;
  private muted = false;
  private stopped = false;
  private frames = 0;
  private maxLevel = 0;
  private captureAt = 0;
  private tapAt = 0;
  private retried = false;
  private stalls = new Set<Stall>();
  private watch: ReturnType<typeof setInterval> | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private cleanups: (() => void)[] = [];
  private micAt = 0;
  private asked = false;
  private reason = "vad-loading";
  private readonly opts: CallAudioOptions;

  constructor(opts: CallAudioOptions) {
    this.opts = opts;
    this.pipeline = new SpeechPipeline({
      onSpeechStart: () => this.safely(() => this.opts.onSpeechStart()),
      onUtterance: (audio) => {
        const wav = encodeWav(audio);
        this.safely(() => this.opts.onUtterance(wav));
      },
      diag: (event, detail) => this.diag(event, `${detail} ms=${this.ms()}`),
      now: () => performance.now(),
    });
    this.started = new Promise<CallAudio>((resolve, reject) => {
      this.resolveStart = resolve;
      this.rejectStart = reject;
    });
  }

  run(): Promise<CallAudio> {
    const signal = this.opts.signal;
    if (signal?.aborted) {
      this.fail(new DOMException("The call audio was cancelled", "AbortError"), false);
      return this.started;
    }
    if (signal) {
      const abort = () => this.fail(new DOMException("The call audio was cancelled", "AbortError"), false);
      signal.addEventListener("abort", abort, { once: true });
      this.cleanups.push(() => signal.removeEventListener("abort", abort));
    }
    this.begin().catch((error: unknown) => this.fail(error, true));
    return this.started;
  }

  private ms(): number {
    return Math.round(performance.now() - this.startedAt);
  }

  private diag(event: string, detail: string): void {
    try {
      this.opts.onDiag?.(event, detail);
    } catch {
      void 0;
    }
  }

  private safely(action: () => void): void {
    try {
      action();
    } catch (error) {
      console.error(error);
    }
  }

  private async begin(): Promise<void> {
    const Context = audioContextClass();
    const context = new Context();
    this.context = context;
    void context.resume().catch(() => {});
    let changes = 0;
    context.onstatechange = () => {
      changes += 1;
      if (changes <= 5) this.diag("ctx-state", `${context.state} ms=${this.ms()}`);
    };
    this.watchSilero();
    this.watch = setInterval(() => this.check(), WATCH_MS);
    const stream = await openMicrophone();
    if (this.stopped) {
      closeMicrophone(stream);
      return;
    }
    this.stream = stream;
    this.micAt = performance.now();
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings?.() ?? {};
    this.diag("mic-open", `ms=${this.ms()} label=${track?.label ?? "?"} rate=${settings.sampleRate ?? "?"} ctxRate=${context.sampleRate} ctx=${context.state}`);
    this.source = context.createMediaStreamSource(stream);
    this.downsampler = new Downsampler(context.sampleRate);
    let tap: FrameTap;
    try {
      tap = await tapWithWorklet(context, this.source, this.onBlock);
    } catch (error) {
      this.diag("worklet-failed", errorDetail(error));
      tap = tapWithScriptProcessor(context, this.source, this.onBlock);
    }
    if (this.stopped || this.tap) {
      tap.stop();
      return;
    }
    this.tap = tap;
    this.captureAt = performance.now();
    this.tapAt = this.captureAt;
    this.diag("capture", `processor=${tap.processor} ms=${this.ms()} ctx=${context.state}`);
  }

  private watchSilero(): void {
    const load = loadSilero();
    if (load.engine) {
      this.pipeline.useSilero(load.engine.stream());
      this.reason = "prewarmed";
      this.diag("vad-ready", `prewarmed loadedIn=${load.steps.at(-1)?.at ?? "?"}ms`);
      return;
    }
    this.diag("vad-loading", `${load.steps.map((step) => `${step.name}@${step.at}`).join(" ") || "started"} ${load.progress()}`);
    this.cleanups.push(load.listen((step) => this.diag(step.name, `${step.detail} load=${step.at}ms call=${this.ms()}ms`)));
    for (const at of SLOW_VAD_MS) {
      this.timers.push(
        setTimeout(() => {
          if (!this.stopped && !load.engine && !load.error) this.diag("vad-slow", load.progress());
        }, at),
      );
    }
    load.promise.then(
      (engine) => {
        if (this.stopped) return;
        this.pipeline.offerSilero(engine.stream());
        if (this.muted || this.frames === 0) this.adopt();
      },
      () => {
        if (this.stopped) return;
        this.reason = "vad-failed";
        if (this.frames > 0) this.diag("detector", `energy reason=vad-failed ms=${this.ms()}`);
        if (this.retried) return;
        this.retried = true;
        this.timers.push(
          setTimeout(() => {
            if (this.stopped) return;
            this.diag("vad-retry", `ms=${this.ms()}`);
            this.watchSilero();
          }, VAD_RETRY_MS),
        );
      },
    );
  }

  private adopt(): void {
    if (!this.pipeline.adoptOffer()) return;
    this.reason = "loaded";
    if (this.frames > 0) this.diag("detector", `silero ms=${this.ms()} replayed=0 speaking=false`);
  }

  private check(): void {
    if (this.stopped || this.frames > 0) return;
    const context = this.context;
    if (!context) return;
    const now = performance.now();
    if (!this.stream) {
      if (now - this.startedAt > STALL_MS && !this.asked) {
        this.asked = true;
        void permissionState().then((state) => {
          if (!this.stopped && !this.stream) this.stall(state === "prompt" ? "permission" : "opening", `permission=${state} ms=${this.ms()}`);
        });
      }
      return;
    }
    if (!this.tap) {
      if (now - this.micAt > STALL_MS && this.source) {
        this.diag("worklet-stuck", `ms=${this.ms()}`);
        this.tap = tapWithScriptProcessor(context, this.source, this.onBlock);
        this.captureAt = this.micAt;
        this.tapAt = now;
        this.stall("silent", `fallback=ScriptProcessor ms=${this.ms()}`);
      }
      return;
    }
    if (context.state !== "running") {
      this.stall("suspended", `ctx=${context.state} ms=${this.ms()}`);
      void context.resume().catch(() => {});
      this.captureAt = now;
      this.tapAt = now;
      return;
    }
    if (now - this.tapAt <= STALL_MS) return;
    if (this.tap.processor === "AudioWorklet" && this.source) {
      this.diag("no-frames", `processor=AudioWorklet ms=${this.ms()} ctx=${context.state}`);
      this.tap.stop();
      this.tap = tapWithScriptProcessor(context, this.source, this.onBlock);
      this.tapAt = now;
      this.stall("silent", `fallback=ScriptProcessor ms=${this.ms()}`);
      return;
    }
    const left = Math.max(0, Math.round(this.captureAt + NO_AUDIO_MS - now));
    this.stall("no-audio", `processor=${this.tap.processor} ms=${this.ms()} leftMs=${left}`, left);
    if (left === 0) this.fail(new NoAudioError(), true);
  }

  private stall(reason: Stall, detail: string, leftMs: number | null = null): void {
    if (this.stalls.has(reason)) return;
    this.stalls.add(reason);
    this.diag("stall", `${reason} ${detail}`);
    if (reason === "suspended") {
      const resume = () => {
        void this.context?.resume().catch(() => {});
      };
      for (const type of ["pointerdown", "keydown", "touchend"] as const) {
        window.addEventListener(type, resume, true);
        this.cleanups.push(() => window.removeEventListener(type, resume, true));
      }
    }
    this.safely(() => this.opts.onStall?.(reason, leftMs));
  }

  private onBlock = (samples: Float32Array): void => {
    if (this.stopped) return;
    this.downsampler?.push(samples, this.onFrame);
  };

  private onFrame = (frame: Float32Array): void => {
    this.frames += 1;
    if (this.frames === 1) this.firstFrame();
    const current = this.muted ? 0 : level(frame);
    if (current > this.maxLevel) this.maxLevel = current;
    this.safely(() => this.opts.onLevel?.(current));
    if (this.muted) return;
    this.backlog += 1;
    this.queue = this.queue
      .then(() => this.detect(frame))
      .catch((error: unknown) => this.diag("detect-error", errorDetail(error)))
      .finally(() => {
        this.backlog -= 1;
      });
  };

  private firstFrame(): void {
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    this.diag("first-frame", `ms=${this.ms()} processor=${this.tap?.processor ?? "?"} detector=${this.pipeline.detector}`);
    this.diag("detector", `${this.pipeline.detector} reason=${this.reason} ms=${this.ms()}`);
    this.timers.push(setTimeout(() => this.report(), LEVEL_REPORT_MS));
    this.settled = true;
    this.resolveStart({ stop: () => this.stop(), setMuted: (muted) => this.setMuted(muted) });
  }

  private async detect(frame: Float32Array): Promise<void> {
    if (this.stopped || this.muted) return;
    await this.pipeline.push(frame, echoGuard(ECHO_HOLD_MS), this.backlog);
  }

  private report(): void {
    if (this.stopped) return;
    const pipeline = this.pipeline;
    this.diag(
      "levels",
      `frames=${this.frames} maxLevel=${this.maxLevel.toFixed(3)} maxSpeech=${pipeline.maxSpeech.toFixed(2)} floor=${pipeline.energy.floorDb.toFixed(1)}dB detector=${pipeline.detector} starts=${pipeline.speechStarts} utterances=${pipeline.utterances} misfires=${pipeline.misfires} ctx=${this.context?.state ?? "?"} muted=${this.muted} backlog=${this.backlog} sileroMs=${pipeline.sileroMs.toFixed(2)}`,
    );
  }

  private setMuted(muted: boolean): void {
    this.muted = muted;
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted;
    if (muted) {
      this.pipeline.reset();
      if (this.pipeline.offerPending) this.adopt();
    }
  }

  private fail(error: unknown, report: boolean): void {
    if (this.stopped) return;
    if (report) this.diag("mic-failed", `${errorDetail(error)} ms=${this.ms()}`);
    this.stop();
    if (!this.settled) {
      this.settled = true;
      this.rejectStart(error);
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.pipeline.reset();
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    for (const cleanup of this.cleanups.splice(0)) this.safely(cleanup);
    this.safely(() => this.tap?.stop());
    this.safely(() => this.source?.disconnect());
    if (this.stream) closeMicrophone(this.stream);
    const context = this.context;
    if (context) {
      context.onstatechange = null;
      void context.close().catch(() => {});
    }
  }
}

export function startCallAudio(opts: CallAudioOptions): Promise<CallAudio> {
  return new CallCapture(opts).run();
}
