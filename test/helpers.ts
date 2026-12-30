import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Config, loadConfig } from "../server/config.ts";
import { type App, type AppOverrides, type CallLike, createApp } from "../server/main.ts";
import type { SubStartInput } from "../server/subagents.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import type { Announcement, Arrival, CallDeps, CallPeer, CallView } from "../server/voice/call.ts";
import { fakeTranscribeFile } from "../server/voice/longform.ts";
import type { VoiceProvider } from "../server/voice/provider.ts";

const madeDirs = new Set<string>();

process.once("exit", () => {
  for (const dir of madeDirs) rmSync(dir, { recursive: true, force: true });
});

export function tempDir(prefix = "crew-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  madeDirs.add(dir);
  return dir;
}

export type Fixture = { dir: string; home: string; agentsFile: string; rulesDir: string; cfg: Config };

export type AgentsArg = object[] | ((defaults: Record<string, unknown>[]) => object[]);

export function fixture(env: Record<string, string> = {}, agents?: AgentsArg): Fixture {
  const dir = tempDir();
  const home = join(dir, "home");
  const rulesDir = join(dir, "rules");
  mkdirSync(rulesDir, { recursive: true });
  writeFileSync(join(rulesDir, "SHARED.md"), "# You are {{name}} ({{id}})\n\nWork in {{projectRoot}}. Memory: {{memoryDir}}.\n");
  writeFileSync(join(rulesDir, "SUBAGENT.md"), "# Sub-agent of {{name}}\n\nReport to {{name}} only.\n");
  writeFileSync(join(rulesDir, "alpha.md"), "## Your area: Alpha\n\nAlpha lives in {{projectRoot}}.\n");
  writeFileSync(join(rulesDir, "beta.md"), "## Your area: Beta\n");
  const agentsFile = join(dir, "agents.json");
  const defaults: Record<string, unknown>[] = [
    { id: "alpha", name: "Alpha", projectRoot: join(dir, "projects/alpha"), identity: join(rulesDir, "alpha.md"), worktrees: true },
    { id: "beta", name: "Beta", projectRoot: join(dir, "projects/beta"), identity: join(rulesDir, "beta.md"), worktrees: false },
  ];
  writeFileSync(agentsFile, JSON.stringify(typeof agents === "function" ? agents(defaults) : (agents ?? defaults)));
  const cfg = loadConfig({
    CREW_CONFIG_DIR: join(dir, "config"),
    CREW_OWNER_NAME: "Andrei",
    CREW_HOME: home,
    CREW_PROJECTS_DIR: join(dir, "new-projects"),
    CREW_HOST: "127.0.0.1",
    CREW_PORT: "0",
    CREW_T3: "fake",
    CREW_VOICE: "fake",
    CREW_AGENTS: agentsFile,
    CREW_RULES_DIR: rulesDir,
    CREW_WEB_DIST: join(dir, "web-dist"),
    CREW_POLL_MS: "60000",
    CREW_CALL_POLL_MS: "0",
    CREW_WATCHDOG_MS: "3600000",
    T3_DB: join(dir, "missing.sqlite"),
    CLAUDE_CONFIG_DIR: join(dir, "claude"),
    ...env,
  });
  return { dir, home, agentsFile, rulesDir, cfg };
}

export class Clock {
  ms: number;

  constructor(iso = "2026-12-01T10:00:00.000Z") {
    this.ms = Date.parse(iso);
  }

  now = (): Date => new Date(this.ms);

  advance(ms: number): void {
    this.ms += ms;
  }

  set(iso: string): void {
    this.ms = Date.parse(iso);
  }
}

export class StubCalls implements CallLike {
  readonly deps: CallDeps;
  readonly log: string[] = [];
  readonly replies: { callId: string; text: string }[] = [];
  readonly bound: string[] = [];
  readonly gone: string[] = [];
  readonly calls = new Map<string, CallView>();
  private readonly endings = new Map<string, AbortController>();
  private seq = 0;

  constructor(deps: CallDeps) {
    this.deps = deps;
  }

  private make(agentId: string, direction: "in" | "out", status: CallView["status"], reason: string | null, notice = false): CallView {
    this.seq += 1;
    const startedAt = new Date().toISOString();
    const call: CallView = { id: `call${this.seq}`, agentId, direction, status, reason, startedAt, firstAt: startedAt, endedAt: null, transcript: [], ...(notice ? { notice: true } : {}) };
    this.calls.set(call.id, call);
    this.deps.saveCall({ ...call });
    return call;
  }

  start(agentId: string): CallView {
    this.log.push(`start ${agentId}`);
    return this.make(agentId, "in", "active", null);
  }

  ring(agentId: string, reason: string): CallView {
    this.log.push(`ring ${agentId} ${reason}`);
    return this.make(agentId, "out", "ringing", reason);
  }

  readonly announced: { agentId: string; text: string; callId: string }[] = [];
  announceBusy = false;

  announce(agentId: string, notice: Announcement): CallView | null {
    if (this.announceBusy) return null;
    const active = [...this.calls.values()].find((call) => call.status === "active");
    const call = active ?? this.make(agentId, "out", "ringing", notice.text, true);
    this.announced.push({ agentId: call.agentId, text: notice.text, callId: call.id });
    return { ...call };
  }

  withdraw(callId: string): void {
    this.log.push(`withdraw ${callId}`);
    this.finish(callId, "ended");
  }

  finish(callId: string, status: CallView["status"]): void {
    const call = this.calls.get(callId);
    if (!call || (status === "ended" && call.status !== "ringing" && call.status !== "active")) return;
    call.status = status;
    this.deps.saveCall({ ...call });
  }

  async accept(callId: string): Promise<void> {
    this.log.push(`accept ${callId}`);
    const call = this.calls.get(callId);
    if (call) {
      call.status = "active";
      this.deps.saveCall({ ...call });
    }
  }

  decline(callId: string): void {
    this.log.push(`decline ${callId}`);
    const call = this.calls.get(callId);
    if (call) {
      call.status = "declined";
      this.deps.saveCall({ ...call });
    }
  }

  endSignal(callId: string): AbortSignal | null {
    if (this.calls.get(callId)?.status !== "active") return null;
    const ending = this.endings.get(callId) ?? new AbortController();
    this.endings.set(callId, ending);
    return ending.signal;
  }

  end(callId: string): void {
    this.log.push(`end ${callId}`);
    this.endings.get(callId)?.abort();
    const call = this.calls.get(callId);
    if (call) {
      call.status = "ended";
      call.endedAt = new Date().toISOString();
      this.deps.saveCall({ ...call });
      void this.deps.sendToAgent(call.agentId, "[Andrei · call ended]", "call-control", callId).catch(() => {});
    }
  }

  async utterance(callId: string, audio: Buffer, mime: string, streamId: string | null = null, sound: object | null = null): Promise<void> {
    this.log.push(`utterance ${callId} ${mime} ${audio.toString("utf8")}${streamId ? ` stream ${streamId}` : ""}${sound ? ` sound ${JSON.stringify(sound)}` : ""}`);
    const call = this.calls.get(callId);
    if (call) await this.deps.sendToAgent(call.agentId, audio.toString("utf8"), "andrei-call", callId);
  }

  async typed(callId: string, text: string): Promise<void> {
    this.log.push(`typed ${callId} ${text}`);
  }

  bargeIn(callId: string): void {
    this.log.push(`bargein ${callId}`);
  }

  streamAudio(callId: string, streamId: string, pcm: Buffer): void {
    this.log.push(`stream ${callId} ${streamId} ${pcm.length}`);
  }

  clientBound(callId: string): void {
    this.bound.push(callId);
  }

  clientGone(callId: string): void {
    this.gone.push(callId);
  }

  async agentReply(callId: string, text: string): Promise<void> {
    this.replies.push({ callId, text });
  }

  readonly merges: { callId: string; into: string }[] = [];

  async agentMerged(callId: string, _run: unknown, into: string): Promise<void> {
    this.merges.push({ callId, into });
  }

  readonly interims: { callId: string; text: string }[] = [];
  readonly says: { callId: string; text: string }[] = [];
  quietNow = false;

  agentInterim(callId: string, text: string): void {
    this.interims.push({ callId, text });
  }

  agentSays(callId: string, text: string): void {
    this.says.push({ callId, text });
  }

  quiet(agentId: string): boolean {
    return this.quietNow && this.activeCall(agentId)?.status === "active";
  }

  hearing(callId: string): void {
    this.log.push(`hearing ${callId}`);
  }

  activeCall(agentId: string): CallView | null {
    for (const call of this.calls.values()) if (call.agentId === agentId && (call.status === "active" || call.status === "ringing")) return { ...call };
    return null;
  }

  get(callId: string): CallView | null {
    const call = this.calls.get(callId);
    return call ? { ...call } : null;
  }

  floorVersion(callId: string): number | undefined {
    return this.calls.get(callId)?.floor?.floorVersion;
  }

  private readonly opened = new Set<string>();

  async open(agentId: string, arrival: Arrival): Promise<CallView> {
    this.log.push(`open ${agentId} from ${arrival.from.agentId}`);
    const call = this.make(agentId, "in", "active", null);
    this.opened.add(call.id);
    return { ...call, from: { ...arrival.from, note: arrival.note } };
  }

  abandon(callId: string, why: string): boolean {
    this.log.push(`abandon ${callId} ${why}`);
    if (!this.opened.delete(callId)) return false;
    this.endings.get(callId)?.abort();
    this.calls.delete(callId);
    return true;
  }

  claim(callId: string): CallView | null {
    this.log.push(`claim ${callId}`);
    return null;
  }

  async transfer(callId: string, to: { agentId: string; note?: string | null; intro?: string[] }): Promise<CallView> {
    this.log.push(`transfer ${callId} ${to.agentId}`);
    return this.make(to.agentId, "in", "active", null);
  }

  async transferAway(callId: string, to: CallPeer): Promise<void> {
    this.log.push(`transferAway ${callId} ${to.environment?.name ?? ""}/${to.agentId}`);
  }
}

export function png(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33);
  bytes.writeUInt32BE(0x89504e47, 0);
  bytes.writeUInt32BE(0x0d0a1a0a, 4);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

export const fakeVoice: VoiceProvider = {
  async transcribe(audio: Buffer) {
    const text = audio.toString("utf8");
    return text.startsWith("FAKE:") ? { text: text.slice(5), language: "ru" } : { text: "тестовая фраза", language: "ru" };
  },
  async speak() {
    return Buffer.from("mp3");
  },
  transcribeFile(path: string, _mime: string, signal?: AbortSignal) {
    return fakeTranscribeFile(path, signal);
  },
};

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

export function m4a(seconds: number, speech = "", opts: { moovLast?: boolean } = {}): Buffer {
  const ftyp = box("ftyp", Buffer.from("M4A \0\0\0\0M4A isom", "latin1"));
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(600, 12);
  mvhd.writeUInt32BE(Math.round(seconds * 600), 16);
  const moov = box("moov", box("mvhd", mvhd), box("trak", Buffer.alloc(24)));
  const mdat = box("mdat", Buffer.from(speech ? `FAKE:${speech}` : "audio", "utf8"));
  return Buffer.concat(opts.moovLast ? [ftyp, mdat, moov] : [ftyp, moov, mdat]);
}

export type TestApp = App & { fake: FakeT3; stub: StubCalls; clock: Clock; fx: Fixture; cleanup(): Promise<void> };

export function makeApp(opts: { env?: Record<string, string>; agents?: AgentsArg; clock?: Clock; fx?: Fixture; overrides?: AppOverrides; fake?: FakeT3 } = {}): TestApp {
  const fx = opts.fx ?? fixture(opts.env, opts.agents);
  const clock = opts.clock ?? new Clock();
  const fake = opts.fake ?? new FakeT3({ now: clock.now });
  let stub: StubCalls | null = null;
  const startedAt = clock.ms;
  const app = createApp(fx.cfg, {
    t3: fake,
    voice: fakeVoice,
    clock: clock.now,
    uptime: () => clock.ms - startedAt,
    gitHead: async () => "main",
    randomSuffix: () => "ab12",
    calls: (deps) => {
      stub = new StubCalls(deps);
      return stub;
    },
    videoTools: null,
    ...opts.overrides,
  });
  fake.autoReply = null;
  return Object.assign(app, {
    fake,
    stub: stub!,
    clock,
    fx,
    cleanup: async () => {
      await app.stop();
      fake.close();
      rmSync(fx.dir, { recursive: true, force: true });
    },
  });
}

export const BOOT_INPUT = "[Crew · test boot]\nTests start every agent with this input.";

export async function boot(app: TestApp): Promise<{ alpha: string; beta: string }> {
  await app.supervisor.poll();
  await app.agents.sendToAgent("alpha", BOOT_INPUT, "other");
  await app.agents.sendToAgent("beta", BOOT_INPUT, "other");
  const alpha = app.store.agent("alpha")!.current_thread_id!;
  const beta = app.store.agent("beta")!.current_thread_id!;
  app.fake.reply(alpha, "[[topic: general]]\n(silent)");
  app.fake.reply(beta, "[[topic: general]]\n(silent)");
  await app.supervisor.poll();
  return { alpha, beta };
}

export function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs = 5000, stepMs = 20): Promise<T> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value: T | null | undefined | false;
      try {
        value = fn();
      } catch (error) {
        reject(error);
        return;
      }
      if (value) return resolve(value);
      if (Date.now() - started > timeoutMs) return reject(new Error("waitFor timed out"));
      setTimeout(tick, stepMs);
    };
    tick();
  });
}

export function unstamp(text: string): string {
  return text.replace(/^(\[[^\n]*?) · (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]/gm, "$1]");
}

export function sentTo(app: { fake: FakeT3 }, threadId: string): string[] {
  return app.fake.sentTo(threadId).map(unstamp);
}

export function userMessages(app: { fake: FakeT3 }, threadId: string): string[] {
  return app.fake.userMessages(threadId).map(unstamp);
}

export async function startSub(app: App, agentId: string, input: SubStartInput): Promise<string> {
  const started = await app.subs.start(agentId, input);
  const threadId = await started.started;
  if (!threadId) throw new Error(`sub-agent «${input.title}» did not start`);
  return threadId;
}
