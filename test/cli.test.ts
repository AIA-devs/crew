import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { commandTable, readCommand } from "../cli/commands.ts";
import { repoRoot } from "../server/config.ts";
import { steeredSubText } from "../server/subagents.ts";
import { boot, Clock, makeApp, startSub, type TestApp, sentTo, tempDir, unstamp, userMessages } from "./helpers.ts";

const CLI = join(repoRoot, "cli", "crew.ts");

type Run = { code: number | null; stdout: string; stderr: string };

function crew(args: string[], opts: { env?: Record<string, string | undefined>; input?: string; openStdin?: boolean } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CREW_CONFIG_DIR: join(tmpdir(), `crew-cli-no-install-${process.pid}`) };
    for (const [key, value] of Object.entries(opts.env ?? {})) if (value !== undefined) env[key] = value;
    const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], { env, stdio: ["pipe", "pipe", "pipe"], timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    if (!opts.openStdin) child.stdin.end(opts.input ?? "");
  });
}

describe("crew <command> --help", () => {
  const table = commandTable("Owner");
  const names = table.flatMap((command) => command.names);
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, text: "sent" }));
  });
  let env: Record<string, string> = {};

  before(async () => {
    const home = tempDir();
    writeFileSync(join(home, "cli-token"), "token\n");
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    env = { CREW_HOME: home, CREW_PORT: String((server.address() as AddressInfo).port), T3CODE_THREAD_ID: "thread" };
  });

  after(() => {
    server.close();
  });

  test("every command prints its own help, waits for no stdin and asks the server for nothing", async () => {
    const left = [...names];
    const worker = async () => {
      for (let name = left.shift(); name; name = left.shift()) {
        const run = await crew([...name.split(" "), "--help"], { env, openStdin: true });
        assert.deepEqual([run.code, run.stderr], [0, ""], name);
        assert.ok(run.stdout.startsWith("  crew ") && run.stdout.includes(`crew ${name}`), `${name}: ${run.stdout}`);
        assert.ok(name === "say" || !run.stdout.includes("crew say"), name);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    assert.deepEqual(requests, []);
  });

  test("--help and -h count after other arguments and in the place of an option's value too, and an unknown option is refused by its name", () => {
    for (const command of table) {
      for (const name of command.names) {
        const words = name.split(" ");
        const help = readCommand(table, [...words, "--help"]);
        assert.ok("help" in help, name);
        for (const rest of [["-h"], ["x1", "some text", "--help"], ...(command.values ?? []).map((option) => [`--${option}`, "-h"])]) assert.deepEqual(readCommand(table, [...words, ...rest]), help, [name, ...rest].join(" "));
        assert.throws(() => readCommand(table, [...words, "x1", "some text", "--nonsense"]), { message: `unknown option --nonsense (crew ${name} --help)${command.text ? "; a text that begins with -- goes in on stdin (-)" : ""}` }, name);
      }
    }
  });

  test("a group prints the help of all its commands, crew help <command> is the same as --help, and an unknown command stays an error", async () => {
    const sub = await crew(["sub", "--help"], { env });
    for (const name of names) assert.equal(sub.stdout.includes(`crew ${name} `), name.startsWith("sub "), name);
    assert.deepEqual(await crew(["help", "sub", "park"], { env }), await crew(["sub", "park", "--help"], { env }));
    const unknown = await crew(["sya", "--help"], { env });
    assert.deepEqual([unknown.code, unknown.stderr], [1, "crew: unknown command sya (crew --help)\n"]);
    assert.deepEqual(requests, []);
  });
});

describe("crew CLI", () => {
  let app: TestApp;
  let alpha = "";
  let env: Record<string, string> = {};

  before(async () => {
    app = makeApp({ overrides: { closeWorktree: async ({ unmerged }) => (unmerged ? { removed: true } : { removed: false, reason: "1 commit not in main", onlyUnmerged: true }) } });
    ({ alpha } = await boot(app));
    const port = await app.listen();
    env = { CREW_HOME: app.fx.home, CREW_PORT: String(port), T3CODE_THREAD_ID: alpha };
  });

  after(async () => {
    await app.cleanup();
  });

  test("--help lists every command with one line each", async () => {
    const run = await crew(["--help"]);
    assert.equal(run.code, 0);
    for (const command of ["crew say", "crew ask", "crew call --reason", "crew sub start --title", "crew sub send", "crew sub list", "crew sub show", "crew sub link", "crew sub park <id> [--reason <text>]", "crew sub done", "crew bg [--model sonnet|haiku|opus|fable]", "crew tell <agent> [--task <slug>]", "crew reply <t-id> [--task <slug>]", "crew agenda add", "crew agenda done", "crew agenda list", "crew todo add <title>|-", "crew todo done <id> [<id>…]", "crew todo undone <id> [<id>…]", "crew todo rename <id> <title>|-", "crew todo remove <id> [<id>…]", "crew todo list", "crew later --at", "crew later --every", "crew later list", "crew later cancel", "crew watch --check", "crew watch list", "crew sleep on|off", "crew model opus|fable", "crew reset --reason", "crew status", "crew devices", "crew push-test [text]", "crew push-test --card [question]", "crew push-log [N]", "crew diag [N]", "crew app-log [N]"]) {
      assert.ok(run.stdout.includes(command), command);
    }
  });

  test("crew.env in the install's folder gives the CLI its home, port and the owner's name", async () => {
    const install = join(app.fx.dir, "install");
    mkdirSync(install, { recursive: true });
    writeFileSync(join(install, "crew.env"), `CREW_HOME=${app.fx.home}\nCREW_PORT=${env.CREW_PORT}\nCREW_OWNER_NAME=Vanya\n`);
    const status = await crew(["status"], { env: { CREW_CONFIG_DIR: install, T3CODE_THREAD_ID: alpha } });
    assert.equal(status.code, 0, status.stderr);
    const help = await crew(["--help"], { env: { CREW_CONFIG_DIR: install } });
    assert.ok(help.stdout.includes("post a message to Vanya right now"), help.stdout);
    assert.ok((await crew(["--help"])).stdout.includes("post a message to Owner right now"));
  });

  test("without T3CODE_THREAD_ID it fails with a one-line error", async () => {
    const run = await crew(["status"], { env: { ...env, T3CODE_THREAD_ID: undefined } });
    assert.equal(run.code, 1);
    assert.equal(run.stderr, "crew: T3CODE_THREAD_ID is not set; run crew inside a Crew agent thread\n");
  });

  test("crew notify works outside agent threads and hands the text to the agent as an event", async () => {
    const run = await crew(["notify", "alpha", "--from", "RVN orchestrator", "--re", "vw-311", "-"], { env: { ...env, T3CODE_THREAD_ID: undefined }, input: "Лид vw-311 ждёт решения по ценам.\n" });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, "queued for alpha\n");
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    await app.agents.kick("alpha");
    assert.equal(sentTo(app, alpha).at(-1), "[RVN orchestrator · re vw-311]\nЛид vw-311 ждёт решения по ценам.");
    const unknown = await crew(["notify", "nobody", "привет"], { env });
    assert.equal(unknown.code, 1);
    assert.equal(unknown.stderr, "crew: unknown agent nobody\n");
    const wrongToken = await crew(["notify", "alpha", "привет"], { env: { ...env, CREW_HOME: app.fx.dir } });
    assert.equal(wrongToken.code, 1);
    const usage = await crew(["notify", "alpha"], { env });
    assert.match(usage.stderr, /usage: crew notify/);
  });

  test("crew notify --sub prints where the message went and exits 0 both ways; an empty id counts as one; a server that does not know --sub yet gets nothing and the command fails", async () => {
    const outside = { ...env, T3CODE_THREAD_ID: undefined };
    const sub = await startSub(app, "beta", { title: "Конвейер", brief: "b" });
    const running = await crew(["notify", "beta", "--sub", sub, "--from", "CI", "-"], { env: outside, input: "Сборка упала\n" });
    assert.deepEqual([running.code, running.stderr], [0, ""]);
    assert.match(running.stdout, new RegExp(`^held for ${sub}: its turn runs; Crew puts it into that turn within seconds`));
    app.subs.mark("beta", sub, "done");
    const done = await crew(["notify", "beta", "--sub", sub, "Сборка прошла"], { env: outside });
    assert.deepEqual(done, { code: 0, stdout: `given to beta instead of ${sub}: it is marked done\n`, stderr: "" });
    assert.deepEqual(await crew(["notify", "beta", "--sub=", "Сборка прошла"], { env: outside }), { code: 0, stdout: "given to beta instead of the sub-agent: no sub-agent id was given\n", stderr: "" });
    const asked: string[] = [];
    const old = createServer((request, response) => {
      asked.push(request.url ?? "");
      response.writeHead(request.url === "/api/notify" ? 200 : 404, { "content-type": "application/json" });
      response.end(JSON.stringify(request.url === "/api/notify" ? { ok: true, text: "queued for beta" } : { ok: false, error: "not found" }));
    });
    await new Promise<void>((ready) => old.listen(0, "127.0.0.1", ready));
    try {
      const run = await crew(["notify", "beta", "--sub", sub, "Сборка прошла"], { env: { ...outside, CREW_PORT: String((old.address() as AddressInfo).port) } });
      assert.deepEqual(run, { code: 1, stdout: "", stderr: "crew: nothing was sent: the running Crew server does not know --sub yet, it will after its next restart\n" });
      assert.deepEqual(asked, ["/api/notify/sub"]);
    } finally {
      old.close();
    }
  });

  test("crew tell and crew reply: the sender is the calling thread, the id comes back, mistakes give one-line errors", async () => {
    const told = await crew(["tell", "Beta", "--task", "live-bug", "-"], { env, input: "Живой режим виснет.\n" });
    assert.equal(told.code, 0, told.stderr);
    assert.match(told.stdout, /^t(\d+) sent to Beta\. The answer comes back to you as a message headed \[Agent Beta · t\1\]: do not wait or check for it\.\n$/);
    const id = /^(t\d+)/.exec(told.stdout)![1]!;
    const heredoc = await crew(["tell", "beta", "--task", "live-bug"], { env, input: "Второй баг: кнопка не жмётся.\n" });
    assert.equal(heredoc.code, 0, heredoc.stderr);
    assert.equal(app.store.peerConversation(Number(/^t(\d+)/.exec(heredoc.stdout)![1]))[0]!.text, "Второй баг: кнопка не жмётся.");
    const row = app.store.peerConversation(Number(id.slice(1)))[0]!;
    assert.deepEqual([row.from, row.to, row.text, row.task], ["alpha", "beta", "Живой режим виснет.", "live-bug"]);
    const more = await crew(["reply", id, "Лог:", "/tmp/live.log"], { env });
    assert.equal(more.code, 0, more.stderr);
    assert.equal(more.stdout, `sent to Beta in ${id} (message 2 of at most 12)\n`);
    assert.equal(app.store.peerConversation(Number(id.slice(1)))[1]!.text, "Лог: /tmp/live.log");
    const unknown = await crew(["tell", "nobody", "привет"], { env });
    assert.deepEqual([unknown.code, unknown.stderr], [1, 'crew: unknown agent "nobody"; the other super agents: beta (Beta)\n']);
    const outside = await crew(["tell", "beta", "привет"], { env: { ...env, T3CODE_THREAD_ID: undefined } });
    assert.equal(outside.code, 1);
    assert.match((await crew(["tell", "beta"], { env })).stderr, /usage: crew tell <agent>/);
    assert.match((await crew(["reply", id], { env })).stderr, /usage: crew reply <t-id>/);
  });

  test("crew diag prints the call and client diagnostics in Tbilisi time, oldest first, for one call or agent if asked", async () => {
    const clock = new Clock("2026-12-01T23:54:00.000Z");
    const own = makeApp({ env: { CREW_TZ: "Asia/Tbilisi" }, clock });
    try {
      const ownEnv = { CREW_HOME: own.fx.home, CREW_PORT: String(await own.listen()) };
      const empty = await crew(["diag"], { env: ownEnv });
      assert.deepEqual([empty.code, empty.stdout], [0, "no diagnostic events yet\n"]);
      const log = (kind: string, agentId: string | null, detail: unknown) => {
        own.store.addEvent(kind, agentId, detail);
        clock.advance(1_250);
      };
      log("call-diag", "alpha", { callId: "c1", event: "mic-open", detail: "route=receiver\nrate=48000" });
      log("push", "alpha", { purpose: "message", status: 200 });
      log("client-diag", null, { event: "apns-register-failed", detail: "x".repeat(400) });
      log("call-turn", "alpha", { callId: "c1", runId: "r1", outcome: "replied", stt: "привет", sttMs: 820, sendMs: null, totalMs: 4100 });
      log("call-diag", "beta", { callId: "c2", event: "interrupted", detail: "Another call or app took the audio" });
      log("call-say", "alpha", {
        callId: "c1",
        item: 3,
        source: "reply",
        outcome: "done",
        chars: 42,
        sentences: 2,
        textMs: 1200,
        waitMs: 0,
        held: false,
        firstMs: 290,
        sendMs: 1010,
        audioMs: 4200,
        rate: 1.4,
        stalls: 0,
        lateMs: 0,
        bufferedKB: 0,
        load: 0.5,
        tts: [
          { chars: 20, firstMs: 284, doneMs: 600, audioMs: 2000, chunks: 9, mime: "audio/wav" },
          { chars: 22, firstMs: 150, doneMs: null, audioMs: 2200, chunks: 1, mime: "audio/mpeg" },
        ],
      });
      const all = await crew(["diag"], { env: ownEnv });
      assert.equal(all.code, 0, all.stderr);
      assert.equal(
        all.stdout,
        [
          "Wed 2026-12-02 03:54:00 · call-diag · alpha · call c1 · mic-open: route=receiver rate=48000",
          `Wed 2026-12-02 03:54:02 · client-diag · - · apns-register-failed: ${"x".repeat(299)}…`,
          "Wed 2026-12-02 03:54:03 · call-turn · alpha · call c1 · replied: runId=r1 stt=привет sttMs=820 totalMs=4100",
          "Wed 2026-12-02 03:54:05 · call-diag · beta · call c2 · interrupted: Another call or app took the audio",
          "Wed 2026-12-02 03:54:06 · call-say · alpha · call c1 · reply/done: item=3 chars=42 sentences=2 textMs=1200 waitMs=0 held=false firstMs=290 sendMs=1010 audioMs=4200 rate=1.4 stalls=0 lateMs=0 bufferedKB=0 load=0.5 tts=20:284/600/2000,22:150/-/2200mp3",
          "",
        ].join("\n"),
      );
      const last = await crew(["diag", "2"], { env: ownEnv });
      assert.deepEqual(last.stdout.trimEnd().split("\n").map((line) => line.split(" · ")[1]), ["call-diag", "call-say"]);
      const call = await crew(["diag", "--call", "c1"], { env: ownEnv });
      assert.deepEqual(call.stdout.trimEnd().split("\n").map((line) => line.split(" · ")[1]), ["call-diag", "call-turn", "call-say"]);
      const agent = await crew(["diag", "--agent", "beta"], { env: ownEnv });
      assert.equal(agent.stdout, "Wed 2026-12-02 03:54:05 · call-diag · beta · call c2 · interrupted: Another call or app took the audio\n");
      const none = await crew(["diag", "--call", "c9"], { env: ownEnv });
      assert.deepEqual([none.code, none.stdout], [0, "no diagnostic events for call c9\n"]);
      for (const args of [["diag", "zero"], ["diag", "1", "2"]]) {
        const bad = await crew(args, { env: ownEnv });
        assert.deepEqual([bad.code, bad.stderr], [1, "crew: usage: crew diag [N] [--call <callId>|--agent <id>]\n"], args.join(" "));
      }
      const tooMany = await crew(["diag", "501"], { env: ownEnv });
      assert.deepEqual([tooMany.code, tooMany.stderr], [1, "crew: N must be a whole number from 1 to 500\n"]);
    } finally {
      await own.cleanup();
    }
  });

  test("crew app-log prints the Mac and iPhone app diagnostics by the app's own time in Tbilisi time, stacks indented, late arrivals noted, for a time window", async () => {
    const clock = new Clock("2026-12-01T23:54:00.000Z");
    const own = makeApp({ env: { CREW_TZ: "Asia/Tbilisi" }, clock });
    try {
      const port = await own.listen();
      const ownEnv = { CREW_HOME: own.fx.home, CREW_PORT: String(port) };
      const empty = await crew(["app-log"], { env: ownEnv });
      assert.deepEqual([empty.code, empty.stdout, empty.stderr], [0, "no app diagnostics\n", ""]);
      const log = (app: string, build: string, launch: string, seq: number, clientAt: string, event: string, detail: string) => {
        own.store.addEvent("app-diag", null, { app, build, launch, seq, clientAt, event, detail });
        clock.advance(1_000);
      };
      log("mac", "0.1.0 (43)", "aaaa1111", 0, "2026-12-01T23:53:59.120Z", "launch", "cold start 1.8 s");
      log("iphone", "0.1.0 (42)", "bbbb2222", 4, "2026-12-01T19:30:00.250Z", "hang", "main thread blocked 2.4 s\n0  Crew     0x1000 ChatView.body\n1  SwiftUI  0x2000 render\n");
      log("mac", "0.1.0 (43)", "aaaa1111", 1, "2026-12-01T23:48:00.005Z", "win", "1280x800 → 1680x1050");
      log("iphone", "0.1.0 (42)", "bbbb2222", 3, "2026-12-01T19:30:00.250Z", "hang-sample", "");
      const all = await crew(["app-log"], { env: ownEnv });
      assert.equal(all.code, 0, all.stderr);
      const D = "Tue 2026-12-01 23:30:00.250 · iphone 0.1.0 (42) · bbbb2222 · hang-sample · arrived Wed 2026-12-02 03:54:03";
      const B = ["Tue 2026-12-01 23:30:00.250 · iphone 0.1.0 (42) · bbbb2222 · hang: main thread blocked 2.4 s · arrived Wed 2026-12-02 03:54:01", "    0  Crew     0x1000 ChatView.body", "    1  SwiftUI  0x2000 render"];
      const C = "Wed 2026-12-02 03:48:00.005 · mac 0.1.0 (43) · aaaa1111 · win: 1280x800 → 1680x1050 · arrived 03:54:02";
      const A = "Wed 2026-12-02 03:53:59.120 · mac 0.1.0 (43) · aaaa1111 · launch: cold start 1.8 s";
      const out = (...lines: (string | string[])[]) => `${lines.flat().join("\n")}\n`;
      assert.equal(all.stdout, out(D, B, C, A));
      const cases: [string[], string][] = [
        [["app-log", "2"], out("… 2 earlier events not shown (raise N or narrow --since)", C, A)],
        [["app-log", "3"], out("… 1 earlier event not shown (raise N or narrow --since)", B, C, A)],
        [["app-log", "--since", "30m"], out(C, A)],
        [["app-log", "--since", "03:50"], out(A)],
        [["app-log", "--since", "23:00", "--until", "23:59:59"], out(D, B)],
        [["app-log", "--until", "2026-12-02 03:50"], out(D, B, C)],
        [["app-log", "--since=2026-12-01T23:48:00Z"], out(C, A)],
        [["app-log", "--since", "2026-12-02T03:48:00.006+04:00"], out(A)],
        [["app-log", "--mac"], out(C, A)],
        [["app-log", "1", "--iphone"], out("… 1 earlier event not shown (raise N or narrow --since)", B)],
        [["app-log", "--launch", "bbbb2222"], out(D, B)],
        [["app-log", "--since", "90s", "--mac", "--launch", "zzzz"], "no app diagnostics since Wed 2026-12-02 03:52:34 from mac of launch zzzz\n"],
        [["app-log", "--until", "2026-12-01 12:00", "--iphone"], "no app diagnostics until Tue 2026-12-01 12:00:00 from iphone\n"],
      ];
      for (const [args, expected] of cases) {
        const run = await crew(args, { env: ownEnv });
        assert.deepEqual([run.code, run.stdout, run.stderr], [0, expected, ""], args.join(" "));
      }
      own.store.addEvent("app-diag", null, { app: "mac", build: "0.1.0 (43)", launch: "cccc3333", seq: 0, clientAt: new Date(clock.ms + 5 * 60_000).toISOString(), event: "launch", detail: "clock 5 min ahead" });
      clock.advance(60_000);
      const ahead = await crew(["app-log", "--since", "30s"], { env: ownEnv });
      assert.equal(ahead.stdout, "Wed 2026-12-02 03:59:04.000 · mac 0.1.0 (43) · cccc3333 · launch: clock 5 min ahead\n", "a server time up to 10 minutes before --since still counts");
      const response = await fetch(`http://127.0.0.1:${port}/api/app-log`, { method: "POST", headers: { authorization: `Bearer ${own.token}` }, body: JSON.stringify({ limit: 1, app: "mac", launch: "aaaa1111" }) });
      assert.deepEqual(((await response.json()) as { events: unknown }).events, [{ at: "2026-12-01T23:54:00.000Z", clientAt: "2026-12-01T23:53:59.120Z", app: "mac", build: "0.1.0 (43)", launch: "aaaa1111", seq: 0, event: "launch", detail: "cold start 1.8 s" }]);
      const noToken = await fetch(`http://127.0.0.1:${port}/api/app-log`, { method: "POST", body: "{}" });
      assert.equal(noToken.status, 401);
      const help = 'use "90s", "30m", "2h" or "3d" (that long ago), "14:05" or "14:05:30" (today, or yesterday while that time is still ahead), "2026-12-04 14:05[:30]" or "2026-12-04T14:05[:30]" (all in your time zone), or ISO with Z or an offset ("2026-12-04T10:05:00Z")';
      const errors: [string[], string][] = [
        [["app-log", "--since", "yesterday"], `crew: --since: cannot read "yesterday": ${help}\n`],
        [["app-log", "--until", "25:00"], `crew: --until: cannot read "25:00": ${help}\n`],
        [["app-log", "--since", "10m", "--until", "1h"], "crew: --since is after --until\n"],
        [["app-log", "--mac=yes"], "crew: --mac takes no value\n"],
        [["app-log", "5001"], "crew: N must be a whole number from 1 to 5000\n"],
      ];
      for (const args of [["app-log", "zero"], ["app-log", "1", "2"], ["app-log", "--mac", "--iphone"]]) {
        errors.push([args, "crew: usage: crew app-log [N] [--since <when>] [--until <when>] [--mac|--iphone] [--launch <id>]\n"]);
      }
      for (const [args, expected] of errors) {
        const bad = await crew(args, { env: ownEnv });
        assert.deepEqual([bad.code, bad.stderr], [1, expected], args.join(" "));
      }
      const diag = await crew(["diag"], { env: ownEnv });
      assert.equal(diag.stdout, "no diagnostic events yet\n");
      const pushLog = await crew(["push-log"], { env: ownEnv });
      assert.equal(pushLog.code, 0, pushLog.stderr);
      assert.equal(pushLog.stdout.includes("aaaa1111"), false);
    } finally {
      await own.cleanup();
    }
  });

  test("an unknown thread and a wrong token are rejected", async () => {
    const stranger = await crew(["status"], { env: { ...env, T3CODE_THREAD_ID: "not-a-crew-thread" } });
    assert.equal(stranger.code, 1);
    assert.match(stranger.stderr, /^crew: thread not-a-crew-thread is not a Crew super agent\n$/);
    const wrongHome = await crew(["status"], { env: { ...env, CREW_HOME: app.fx.dir } });
    assert.equal(wrongHome.code, 1);
    assert.match(wrongHome.stderr, /cannot read .*cli-token/);
  });

  test("say posts a chat message mid-turn, from arguments or stdin", async () => {
    assert.deepEqual(await crew(["say", "Начинаю", "работу"], { env }), { code: 0, stdout: "sent\n", stderr: "" });
    assert.equal((await crew(["say", "-"], { env, input: "Из stdin\nвторая строка" })).code, 0);
    const shown = app.store.recentMessages("alpha", 50).filter((m) => m.role === "agent" && m.kind === "text").map((m) => m.body.text);
    assert.deepEqual(shown.slice(-2), ["Начинаю работу", "Из stdin\nвторая строка"]);
  });

  test("text that only mentions --help goes through whole; text that begins with -- is refused as an option and goes in on stdin", async () => {
    const texts = () => app.store.recentMessages("alpha", 500).filter((m) => m.role === "agent" && m.kind === "text").map((m) => m.body.text);
    const before = texts();
    assert.equal((await crew(["say", "Смотри crew say --help и -h"], { env })).code, 0);
    assert.equal((await crew(["say", "-"], { env, input: "--help" })).code, 0);
    assert.deepEqual(texts().slice(before.length), ["Смотри crew say --help и -h", "--help"]);
    const refused = await crew(["say", "--help печатает справку"], { env });
    assert.deepEqual([refused.code, refused.stderr], [1, "crew: unknown option --help (crew say --help); a text that begins with -- goes in on stdin (-)\n"]);
    const late = await crew(["bg", "запусти", "claude", "--model", "opus"], { env });
    assert.deepEqual([late.code, late.stderr], [1, "crew: --model goes before the text; if it is part of the text, quote the text or send it on stdin (-)\n"]);
    const swallowed = await crew(["call", "--reason", "--task"], { env });
    assert.deepEqual([swallowed.code, swallowed.stderr], [1, "crew: --reason needs a value; one that begins with -- is written --reason=<value>\n"]);
    assert.equal(texts().length, before.length + 2);
  });

  test("a command that waits for stdin gives up after 10 s when its stdin is the silent socket of an agent's shell, but waits for a slow pipe", async () => {
    const silent = [["ask"], ["bg"], ["tell", "beta"], ["say", "-"], ["sub", "start", "--title", "x"]];
    const slow = new Promise<number | null>((done) => {
      const child = spawn("bash", ["-c", `(sleep 12; echo "Медленный текст") | "$0" --no-warnings "$1" say -`, process.execPath, CLI], { env: { PATH: process.env.PATH ?? "", CREW_CONFIG_DIR: join(tmpdir(), "crew-cli-no-install"), ...env }, stdio: "ignore" });
      child.on("close", done);
    });
    for (const run of await Promise.all(silent.map((args) => crew(args, { env, openStdin: true })))) {
      assert.equal(run.code, 1);
      assert.match(run.stderr, /^crew: [a-zJSON ]+ expected on stdin, and nothing came in 10 s\n$/);
    }
    assert.equal(await slow, 0);
    assert.equal(app.store.recentMessages("alpha", 5).filter((m) => m.kind === "text").at(-1)!.body.text, "Медленный текст");
  });

  test("ask creates a question card and prints its id; bad input is a clear error", async () => {
    const body = { task: "Рассылка", context: "Готов черновик", question: "Отправляем?", options: ["Да", "Нет"], recommendation: "Отправить в пятницу", ifNoAnswer: "Подожду до понедельника", urgent: true };
    const run = await crew(["ask"], { env, input: JSON.stringify(body) });
    assert.equal(run.code, 0);
    assert.match(run.stdout, /^q\d+\n$/);
    const card = app.store.findQuestion("alpha", run.stdout.trim())!;
    assert.equal(card.body.status, "open");
    assert.equal(card.body.urgent, true);
    assert.deepEqual(card.body.options, ["Да", "Нет"]);
    const invalid = await crew(["ask"], { env, input: "{nope" });
    assert.deepEqual([invalid.code, invalid.stderr], [1, "crew: stdin is not valid JSON\n"]);
    const missing = await crew(["ask"], { env, input: JSON.stringify({ task: "x" }) });
    assert.equal(missing.stderr, "crew: missing fields: question, recommendation\n");
  });

  test("close marks a card answered with the given text", async () => {
    const card = app.actions.ask("alpha", { task: "Голосом", context: "", question: "Да?", recommendation: "Да", ifNoAnswer: "" });
    const qid = card.body.questionId;
    assert.deepEqual(await crew(["close", qid, "--answer", "Андрей сказал да голосом"], { env }), { code: 0, stdout: `${qid} closed\n`, stderr: "" });
    assert.equal(app.store.findQuestion("alpha", qid)!.body.answer, "Андрей сказал да голосом");
    assert.equal(app.store.findQuestion("alpha", qid)!.body.closedBy, "chat");
    const again = await crew(["close", qid, "--answer", "ещё раз"], { env });
    assert.deepEqual([again.code, again.stderr], [1, `crew: ${qid} is already answered\n`]);
    assert.equal((await crew(["close", qid], { env })).stderr, "crew: --answer <text> is required\n");
    assert.equal((await crew(["close", "q999999", "--answer", "x"], { env })).stderr, "crew: no question q999999\n");
    assert.equal((await crew(["close", "12"], { env })).stderr, "crew: usage: crew close <qid> --answer <text>\n");
    assert.ok((await crew(["--help"])).stdout.includes("crew close <qid> --answer <text>"));
  });

  test("call rings Andrei and prints the call id", async () => {
    const run = await crew(["call", "--reason", "Нужен логин"], { env });
    assert.equal(run.code, 0);
    assert.equal(app.stub.calls.get(run.stdout.trim())?.reason, "Нужен логин");
    assert.equal(app.store.findCall(run.stdout.trim())?.body.status, "ringing");
    assert.equal((await crew(["call"], { env })).stderr, "crew: --reason <text> is required\n");
  });

  test("sub start, list, show, send, done", async () => {
    const start = await crew(["sub", "start", "--title", "Экран входа", "--task", "login-screen", "--model", "fable"], { env, input: "Сделай экран входа по макету." });
    assert.equal(start.code, 0, start.stderr);
    assert.match(start.stdout, /^pending-[a-z0-9]{8} starting\n$/);
    const placeholder = start.stdout.split(" ")[0]!;
    await app.subs.idle("alpha");
    const id = app.subs.resolve("alpha", placeholder).thread_id;
    assert.equal(app.store.sub(id)!.link, app.fake.link(id));
    const startCall = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Экран входа");
    assert.ok(startCall && startCall.kind === "start");
    assert.equal(startCall.input.branch, "crew/alpha/ekran-vhoda-ab12");
    assert.equal(startCall.input.worktreeBase, "main");
    assert.equal(startCall.input.model, "claude-fable-5-2");
    assert.match(startCall.input.message, /## Your brief\n\nСделай экран входа по макету\.\n$/);

    const noBrief = await crew(["sub", "start", "--title", "x"], { env, input: "" });
    assert.equal(noBrief.stderr, "crew: the brief on stdin is empty\n");

    app.fake.narrate(id!, "Читаю макет");
    await app.supervisor.poll();
    const list = await crew(["sub", "list"], { env });
    assert.match(list.stdout, new RegExp(`^${id} · active · running · task login-screen · on claudeAgent · last just now "Читаю макет" · «Экран входа»\\n$`));
    assert.equal(app.store.sub(id!)!.task, "login-screen");

    const show = await crew(["sub", "show", id!.slice(0, 8), "--messages", "1"], { env });
    assert.match(show.stdout, /--- assistant · .*\nЧитаю макет\n$/);

    assert.match((await crew(["sub", "show", placeholder], { env })).stdout, new RegExp(`^${id} · active · `));
    const send = await crew(["sub", "send", id!, "-"], { env, input: "Добавь кнопку «Забыл пароль»" });
    assert.equal(send.stdout, `delivered to ${id} into its running turn\n`);
    assert.deepEqual(sentTo(app, id!), [steeredSubText("Добавь кнопку «Забыл пароль»")]);
    app.fake.reply(id!, "Добавил.");
    app.fake.setTokens(id!, 500_000);
    const refused = await crew(["sub", "send", id!, "Новая задача"], { env });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, new RegExp(`^crew: Not sent: ${id} «Экран входа» holds 500k tokens of context`));
    assert.equal((await crew(["sub", "send", "--force", id!, "Ответ:", "да"], { env })).stdout, `delivered to ${id}\n`);
    app.fake.reply(id!, "Ок.");
    assert.equal((await crew(["sub", "send", id!, "--force", "-"], { env, input: "И ещё" })).stdout, `delivered to ${id}\n`);
    assert.deepEqual(sentTo(app, id!), [steeredSubText("Добавь кнопку «Забыл пароль»"), "Ответ: да", "И ещё"]);

    app.fake.reply(id!, "Всё.");
    assert.match((await crew(["sub", "done", id!], { env })).stdout, new RegExp(`^${id} marked done\\nworktree kept, nothing deleted: .*, run crew sub done ${id} --unmerged: the worktree goes, the branch stays\\.\\n$`));
    assert.match((await crew(["sub", "done", id!, "--unmerged"], { env })).stdout, new RegExp(`^${id} marked done\\nworktree removed: .* kept\\)\\n$`));
    assert.equal(app.store.sub(id!)!.state, "done");
    const missing = await crew(["sub", "show", "deadbeef"], { env });
    assert.equal(missing.stderr, "crew: no sub-agent deadbeef (see crew sub list)\n");
  });

  test("sub link follows a thread started outside Crew by id or T3 link; it is listed as linked, refuses sends and done stops following it", async () => {
    const lead = app.fake.createThread({ title: "vw-311 · Turn by turn", projectRoot: app.agents.config("alpha").projectRoot, launchedBy: "orchestrator" });
    await app.fake.send(lead, "/ticket lead");
    const link = await crew(["sub", "link", app.fake.link(lead)], { env });
    assert.equal(link.code, 0, link.stderr);
    assert.equal(link.stdout, `${lead} linked «vw-311 · Turn by turn» · task vw-311 · running\n`);
    assert.equal(app.store.sub(lead)!.linked, 1);
    assert.equal((await crew(["sub", "link", `t3-thread://v2/env/${lead}`], { env })).stdout, `${lead} linked «vw-311 · Turn by turn» · task vw-311 · running\n`);
    const list = await crew(["sub", "list"], { env });
    assert.match(list.stdout, new RegExp(`^${lead} · active · linked · running · task vw-311 · `, "m"));
    const send = await crew(["sub", "send", lead, "Делай"], { env });
    assert.equal(send.code, 1);
    assert.match(send.stderr, /is a linked thread: Crew only follows it and never writes to it/);
    assert.deepEqual(userMessages(app, lead), ["/ticket lead"]);
    assert.match((await crew(["sub", "link", alpha], { env })).stderr, /is a super agent thread/);
    assert.match((await crew(["sub", "link", "no-such-thread"], { env })).stderr, /no-such-thread: thread missing in T3/);
    assert.equal((await crew(["sub", "done", lead], { env })).stdout, `${lead} marked done (Crew no longer follows it)\n`);
    app.fake.reply(lead, "готово");
    await app.supervisor.poll();
    assert.ok(!sentTo(app, alpha).some((m) => m.includes(lead)));
  });

  test("sub start --no-worktree for a worktree agent", async () => {
    const run = await crew(["sub", "start", "--title", "Без дерева", "--no-worktree"], { env, input: "brief" });
    assert.equal(run.code, 0);
    await app.subs.idle("alpha");
    const startCall = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Без дерева");
    assert.ok(startCall && startCall.kind === "start" && startCall.input.worktreeBase === undefined);
  });

  test("bg starts a background job from an argument or stdin and prints its id and title at once", async () => {
    const run = await crew(["bg", "Проверь", "логи", "рассылки"], { env });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^pending-[a-z0-9]{8} starting «Проверь логи рассылки»\n$/);
    const placeholder = run.stdout.split(" ")[0]!;
    await app.subs.idle("alpha");
    const row = app.subs.resolve("alpha", placeholder);
    assert.equal(row.bg, 1);
    const startCall = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Проверь логи рассылки");
    assert.ok(startCall && startCall.kind === "start" && startCall.input.worktreeBase === undefined);
    const piped = await crew(["bg"], { env, input: "Run the unit tests\nand report failures" });
    assert.match(piped.stdout, /^pending-[a-z0-9]{8} starting «Run the unit tests»\n$/);
    await app.subs.idle("alpha");
    const empty = await crew(["bg"], { env, input: "  " });
    assert.equal(empty.code, 1);
    assert.equal(empty.stderr, 'crew: usage: crew bg [--model sonnet|haiku|opus|fable] [--instance <name>] "<what to do>" (or the text on stdin)\n');
    for (const id of [placeholder, piped.stdout.split(" ")[0]!]) app.subs.mark("alpha", id, "stopped");
  });

  test("bg runs on the background model at high effort; --model picks another one for the job", async () => {
    const plain = await crew(["bg", "Найди", "ссылку"], { env });
    assert.equal(plain.code, 0, plain.stderr);
    const opus = await crew(["bg", "--model", "opus", "Разбери", "лог"], { env });
    assert.equal(opus.code, 0, opus.stderr);
    const haiku = await crew(["bg", "--model=haiku", "-"], { env, input: "Сколько места на диске" });
    assert.equal(haiku.code, 0, haiku.stderr);
    await app.subs.idle("alpha");
    const started = (title: string) => {
      const call = app.fake.calls.find((c) => c.kind === "start" && c.input.title === title);
      return call && call.kind === "start" ? [call.input.model, call.input.effort] : null;
    };
    assert.deepEqual(started("Найди ссылку"), ["claude-sonnet-5-6", "high"]);
    assert.deepEqual(started("Разбери лог"), ["claude-opus-5-6", "high"]);
    assert.deepEqual(started("Сколько места на диске"), ["claude-haiku-5-5", "high"]);
    const bad = await crew(["bg", "--model", "gpt", "x"], { env });
    assert.equal(bad.code, 1);
    assert.equal(bad.stderr, "crew: --model must be sonnet, haiku, opus or fable\n");
    for (const run of [plain, opus, haiku]) app.subs.mark("alpha", run.stdout.split(" ")[0]!, "stopped");
  });

  test("agenda add, update, done and list; sleep on and off; status shows both", async () => {
    const added = await crew(["agenda", "add", "--task", "pay", "Оплата", "готова"], { env });
    assert.equal(added.code, 0, added.stderr);
    const id = added.stdout.trim().split(" ")[0]!;
    assert.match(added.stdout, /^a\d+ added\n$/);
    assert.equal((await crew(["agenda", "add", "--task", "pay", "-"], { env, input: "Оплата: два\nварианта" })).stdout, `${id} updated\n`);
    const loose = (await crew(["agenda", "add", "Релиз"], { env })).stdout.trim().split(" ")[0]!;
    assert.notEqual(loose, id);
    assert.equal((await crew(["agenda", "add", "x".repeat(161)], { env })).stderr, "crew: the text is 161 characters; keep it to one line of at most 160\n");
    assert.equal((await crew(["agenda", "add", "--task", "pay"], { env })).code, 1);
    const list = await crew(["agenda", "list"], { env });
    assert.equal(list.stdout, `${id} · pay · Оплата: два варианта · since Tue 2026-12-01 10:00\n${loose} · - · Релиз · since Tue 2026-12-01 10:00\n`);
    const done = await crew(["agenda", "done", loose, "a99999"], { env });
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.stdout, `${loose} done\nno item a99999 on your list (crew agenda list)\n`);
    assert.equal((await crew(["agenda", "done", loose], { env })).stdout, `${loose} was already removed\n`);
    const unknown = await crew(["agenda", "done", "a99999"], { env });
    assert.equal(unknown.code, 1);
    assert.equal(unknown.stderr, "crew: no item a99999 on your list (crew agenda list)\n");
    assert.equal(app.store.agendaItem("alpha", Number(loose.slice(1)))!.doneBy, "agent");
    assert.deepEqual(app.supervisor.agentView("alpha").agenda.map((item) => [item.id, item.task, item.text]), [[id, "pay", "Оплата: два варианта"]]);
    assert.equal((await crew(["sleep", "on"], { env })).stdout, "sleep on since Tue 2026-12-01 10:00\n");
    assert.deepEqual(app.sleep.state(), { since: app.clock.now().toISOString(), by: "alpha" });
    const status = (await crew(["status"], { env })).stdout;
    assert.match(status, new RegExp(`\nTo discuss with Andrei: 1\n  ${id} · pay · Оплата: два варианта\nReminders and watchers: 0\nsleep: on since Tue 2026-12-01 10:00\nContext refresh: `));
    assert.equal((await crew(["sleep", "maybe"], { env })).stderr, "crew: usage: crew sleep on|off\n");
    assert.equal((await crew(["sleep", "off"], { env })).stdout, "sleep off\n");
    assert.equal(app.sleep.state(), null);
    assert.match((await crew(["status"], { env })).stdout, /\nsleep: off\n/);
    assert.deepEqual(app.store.events("sleep-on").map((e) => [e.agentId, (e.detail as { how: string }).how]), [["alpha", "agent"]]);
    assert.equal((await crew(["agenda", "done", id], { env })).stdout, `${id} done\n`);
    assert.equal((await crew(["agenda", "list"], { env })).stdout, "(empty)\n");
  });

  test("todo add, done, undone, rename, remove and list change the owner's own list in the list order; unknown ids and refusals come back as one line", async () => {
    assert.equal((await crew(["todo", "list"], { env })).stdout, "(empty)\n");
    const added = await crew(["todo", "add", "Купить", "молоко"], { env });
    assert.equal(added.code, 0, added.stderr);
    assert.match(added.stdout, /^t\d+ added\n$/);
    const milk = added.stdout.trim().split(" ")[0]!;
    const piped = await crew(["todo", "add", "-"], { env, input: "Позвонить\nмаме\n" });
    assert.equal(piped.code, 0, piped.stderr);
    const call = piped.stdout.trim().split(" ")[0]!;
    assert.equal((await crew(["todo", "add", "x".repeat(201)], { env })).stderr, "crew: the title is 201 characters; keep it to one line of at most 200\n");
    assert.equal((await crew(["todo", "add"], { env })).stderr, "crew: usage: crew todo add <title>|-\n");
    const done = await crew(["todo", "done", milk.slice(1), "t99999"], { env });
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.stdout, `${milk} done\nno task t99999 on the list (crew todo list)\n`);
    assert.equal((await crew(["todo", "done", milk], { env })).stdout, `${milk} was already done\n`);
    const unknown = await crew(["todo", "done", "t99999", "x"], { env });
    assert.equal(unknown.code, 1);
    assert.equal(unknown.stderr, "crew: no task t99999 on the list (crew todo list) no task x on the list (crew todo list)\n");
    assert.equal((await crew(["todo", "done"], { env })).stderr, "crew: usage: crew todo done <id> [<id>…]\n");
    const stamp = app.agents.stamp(app.clock.now());
    assert.equal((await crew(["todo", "list"], { env })).stdout, `${call} · to do · Позвонить маме\n${milk} · done ${stamp} · Купить молоко\n`);
    assert.equal((await crew(["todo", "rename", call, "Позвонить", "папе"], { env })).stdout, `${call} renamed\n`);
    const missing = await crew(["todo", "rename", "t99999", "x"], { env });
    assert.equal(missing.code, 1);
    assert.equal(missing.stderr, "crew: no task t99999 on the list (crew todo list)\n");
    assert.equal((await crew(["todo", "rename", call], { env })).stderr, "crew: usage: crew todo rename <id> <title>|-\n");
    assert.equal((await crew(["todo", "undone", milk, call], { env })).stdout, `${milk} is open again\n${call} was not done\n`);
    assert.deepEqual(app.todos.items().map((item) => [item.id, item.title, item.done]), [[milk, "Купить молоко", false], [call, "Позвонить папе", false]]);
    assert.deepEqual(app.store.events("todo-rename").map((e) => [e.agentId, e.detail]), [["alpha", { itemId: call, title: "Позвонить папе", by: "alpha" }]]);
    assert.equal((await crew(["todo", "remove", milk, "t99999"], { env })).stdout, `${milk} removed\nno task t99999 on the list (crew todo list)\n`);
    assert.equal((await crew(["todo", "remove", milk], { env })).code, 1);
    assert.equal(app.store.todo(Number(milk.slice(1))), null);
    assert.equal((await crew(["todo", "list", "all"], { env })).stderr, "crew: usage: crew todo list\n");
    assert.equal((await crew(["todo", "tick", call], { env })).stderr, "crew: usage: crew todo add|done|undone|rename|remove|list (crew todo --help)\n");
    assert.equal((await crew(["todo", "remove", call], { env })).stdout, `${call} removed\n`);
    assert.equal((await crew(["todo", "list"], { env })).stdout, "(empty)\n");
  });

  test("later and watch: set, list, cancel; refusals come back as one line; status lists them", async () => {
    const once = await crew(["later", "--at", "thu 10:00", "--task", "pay", "Напомнить", "про оплату"], { env });
    assert.equal(once.code, 0, once.stderr);
    const [r1] = once.stdout.split(" ");
    assert.match(once.stdout, /^r\d+ set for Thu 2026-12-03 10:00\n$/);
    const weekly = await crew(["later", "--every", "weekdays 09:00", "--until", "2026-12-31 12:00", "-"], { env, input: "Утренний\nобход" });
    assert.equal(weekly.code, 0, weekly.stderr);
    const [r2] = weekly.stdout.split(" ");
    assert.match(weekly.stdout, /^r\d+ set: weekdays 09:00 until Thu 2026-12-31 12:00, first Wed 2026-12-02 09:00\n$/);
    const watched = await crew(["watch", "--check", "exit 1", "--every", "10m", "--for", "1d", "Сборка", "обработана"], { env });
    assert.equal(watched.code, 0, watched.stderr);
    const [w1] = watched.stdout.split(" ");
    assert.match(watched.stdout, /^w\d+ watching: every 10 min until Wed 2026-12-02 10:00, first check now\n$/);
    await app.schedules.idle();
    assert.equal((await crew(["later", "list"], { env })).stdout, `${r2} · - · weekdays 09:00 until Thu 2026-12-31 12:00, next Wed 2026-12-02 09:00 · Утренний обход\n${r1} · pay · Thu 2026-12-03 10:00 · Напомнить про оплату\n`);
    assert.equal((await crew(["watch", "list"], { env })).stdout, `${w1} · - · every 10 min until Wed 2026-12-02 10:00, last check Tue 2026-12-01 10:00: not yet · Сборка обработана\n    check: exit 1\n`);
    assert.match((await crew(["status"], { env })).stdout, new RegExp(`\nReminders and watchers: 3\n  ${r2} · - · [^\n]+\n  ${r1} · pay · [^\n]+\n  ${w1} · [^\n]+\nsleep: `));
    assert.equal((await crew(["later", "текст"], { env })).stderr, "crew: usage: crew later --at <when> | --every <rule> [--until <when>] [--task <slug>] <text>|-\n");
    assert.equal((await crew(["later", "--at", "10:00", "--every", "2h", "x"], { env })).code, 1);
    assert.match((await crew(["later", "--at", "someday", "x"], { env })).stderr, /^crew: cannot read "someday": use /);
    assert.equal((await crew(["watch", "Сборка"], { env })).stderr, "crew: usage: crew watch --check <command> [--every 5m] [--for 7d] [--task <slug>] <text>|-\n");
    const cancelled = await crew(["later", "cancel", r1!, w1!, "r99999"], { env });
    assert.equal(cancelled.code, 0, cancelled.stderr);
    assert.equal(cancelled.stdout, `${r1} cancelled\n${w1} cancelled\nno reminder or watcher r99999 on your list (crew later list, crew watch list)\n`);
    assert.equal((await crew(["watch", "cancel", r1!], { env })).stdout, `${r1} was already closed\n`);
    const unknown = await crew(["watch", "cancel", "w99999"], { env });
    assert.equal(unknown.code, 1);
    assert.equal(unknown.stderr, "crew: no reminder or watcher w99999 on your list (crew later list, crew watch list)\n");
    assert.equal((await crew(["watch", "list"], { env })).stdout, "(none)\n");
    assert.equal((await crew(["later", "cancel", r2!], { env })).stdout, `${r2} cancelled\n`);
    assert.equal((await crew(["later", "list"], { env })).stdout, "(none)\n");
  });

  test("status shows the start cost of the context once its first turn is measured", async () => {
    assert.match((await crew(["status"], { env })).stdout, /\ncontext: [^\n]+\nstart: not measured yet\n/);
    app.fake.setTokens(alpha, 64_000);
    await app.supervisor.poll();
    assert.match((await crew(["status"], { env })).stdout, /\nstart: 64000 tokens \(within the 80000 budget\)\n/);
  });

  test("the owner can grant and revoke model and voice changes for a single bird", async () => {
    assert.match((await crew(["model"], { env })).stdout, /crew model fable · claude-fable-5-2/);
    assert.match((await crew(["model", "fable"], { env })).stderr, /Only the owner/);
    const voice = app.agents.voices.find((v) => v.id !== app.agents.voiceId("alpha"))!;
    assert.ok((await crew(["voice"], { env })).stdout.includes(`crew voice ${voice.id} · ${voice.name}`));
    assert.match((await crew(["voice", voice.id], { env })).stderr, /Only the owner/);
    app.agents.setAllowSelfChanges("alpha", true);
    assert.equal((await crew(["voice", voice.id], { env })).code, 0);
    assert.equal(app.agents.voiceId("alpha"), voice.id);
    assert.equal((await crew(["model", "fable"], { env })).stdout, "model from your next message on: claude-fable-5-2\n");
    assert.equal(app.store.agent("alpha")!.model, "claude-fable-5-2");
    assert.match((await crew(["model", "gpt"], { env })).stderr, /Unknown model/);
    app.agents.setAllowSelfChanges("alpha", false);
    assert.match((await crew(["model", "opus"], { env })).stderr, /Only the owner/);
    assert.equal(app.store.agent("alpha")!.model, "claude-fable-5-2");
  });

  test("reset", async () => {
    assert.equal((await crew(["reset", "--reason", "тема закрыта"], { env })).stdout, "this context will be dropped after this turn; your next input starts a new one\n");
    const row = app.store.agent("alpha")!;
    assert.ok(row.reset_requested_at);
    assert.equal(row.reset_reason, "тема закрыта");
  });

  test("status shows questions, sub-agents, context size and model", async () => {
    app.fake.setTokens(alpha, 123_456);
    const run = await crew(["status"], { env });
    assert.equal(run.code, 0);
    const lines = run.stdout.trim().split("\n");
    assert.match(lines[0]!, /^Alpha \(alpha\) · \S+ · model claude-fable-5-2$/);
    assert.equal(lines[1], "context: 123456 tokens (cap 300000)");
    assert.equal(lines[2], "start: 64000 tokens (within the 80000 budget)");
    assert.equal(lines[3], `Thread: ${alpha} · on claudeAgent`, "the T3 instance (Claude subscription) the thread runs on");
    assert.match(run.stdout, /Open questions: 1\n  q\d+ «Рассылка»: Отправляем\?/);
    assert.match(run.stdout, /Sub-agents: 1 open \(1 running\), 7 finished/);
    assert.match(run.stdout, / · done · linked · running · task vw-311 · .*«vw-311 · Turn by turn»/);
    assert.equal(lines.at(-1), "Context refresh: drop requested (тема закрыта)");
  });

  test("an old thread of the same agent is still accepted after a refresh", async () => {
    app.agents.dropContext("alpha", "test");
    await app.agents.sendToAgent("alpha", "[Andrei · text]\nновый контекст", "andrei-text");
    assert.notEqual(app.store.agent("alpha")!.current_thread_id, alpha);
    const run = await crew(["say", "из старого треда"], { env });
    assert.equal(run.code, 0);
  });

  test("sub park: listed as parked until its next report; a linked or done one is refused, and mistakes give the usage line", async () => {
    const start = await crew(["sub", "start", "--title", "Лид конвейера", "--task", "pipeline"], { env, input: "Жди задач от конвейера." });
    const placeholder = start.stdout.split(" ")[0]!;
    await app.subs.idle("alpha");
    const id = app.subs.resolve("alpha", placeholder).thread_id;
    app.fake.reply(id, "Жду задач.");
    await app.supervisor.poll();
    const parked = await crew(["sub", "park", id.slice(0, 8), "--reason", "ждёт задач от конвейера"], { env });
    assert.equal(parked.code, 0, parked.stderr);
    assert.equal(parked.stdout, `${id} «Лид конвейера» parked: the watchdog does not report it idle until its next report; a stuck or failed run is still reported\n`);
    assert.match((await crew(["sub", "list"], { env })).stdout, new RegExp(`^${id} · active · idle, parked: ждёт задач от конвейера · task pipeline · `, "m"));
    assert.match((await crew(["status"], { env })).stdout, new RegExp(`\n  ${id} · active · idle, parked: ждёт задач от конвейера · task pipeline · `));
    assert.equal((await crew(["sub", "send", id, "Новая задача"], { env })).stdout, `delivered to ${id}\n`);
    assert.match((await crew(["sub", "list"], { env })).stdout, new RegExp(`^${id} · active · running · `, "m"));
    app.fake.reply(id, "Сделал.");
    assert.match((await crew(["sub", "list"], { env })).stdout, new RegExp(`^${id} · active · idle, waits for a message · `, "m"), "a new report ends the park");

    for (const args of [["sub", "park"], ["sub", "park", id, "extra"], ["sub", "park", id, "--reason", " "]]) assert.equal((await crew(args, { env })).stderr, "crew: usage: crew sub park <id> [--reason <text>]\n", args.join(" "));
    const lead = app.fake.createThread({ title: "vw-312 · Ждёт", projectRoot: app.agents.config("alpha").projectRoot, launchedBy: "orchestrator" });
    await crew(["sub", "link", lead], { env });
    assert.equal((await crew(["sub", "park", lead], { env })).stderr, `crew: ${lead} is a linked thread: the watchdog never reports it idle, so there is nothing to park.\n`);
    await crew(["sub", "done", lead], { env });
    await crew(["sub", "done", id], { env });
    assert.equal((await crew(["sub", "park", id], { env })).stderr, `crew: ${id} «Лид конвейера» is done: the watchdog no longer watches it.\n`);
    assert.equal(app.store.events("subagent-parked").length, 1);
  });
});

describe("crew sub instance and crew sub switch", () => {
  let app: TestApp;
  let env: Record<string, string> = {};
  const OWN_LINE = "Your Claude profile does not load the global rules file: read it first.";

  before(async () => {
    app = makeApp();
    writeFileSync(join(app.fx.rulesDir, "SUBAGENT.md"), `# Sub-agent of {{name}}\n\nRules apply.{{#ownProfile}} ${OWN_LINE}{{/ownProfile}}\n`);
    app.fake.instanceList = [
      { id: "claudeAgent", driver: "claudeAgent", name: "Claude", home: null },
      { id: "codex", driver: "codex", name: "Codex", home: null },
      { id: "claudeSub", driver: "claudeAgent", name: "Claude · Sub-agents", home: null },
      { id: "claudeMicro1", driver: "claudeAgent", name: "Claude · micro1", home: "/srv/claude-micro1" },
      { id: "codexMicro1", driver: "codex", name: "Codex · micro1", home: "/srv/codex-micro1" },
    ];
    const { alpha } = await boot(app);
    const port = await app.listen();
    env = { CREW_HOME: app.fx.home, CREW_PORT: String(port), T3CODE_THREAD_ID: alpha };
  });

  after(async () => {
    await app.cleanup();
  });

  const startInput = (title: string) => {
    const call = app.fake.calls.find((c) => c.kind === "start" && c.input.title === title);
    assert.ok(call && call.kind === "start", `no start for ${title}`);
    return call.input;
  };

  test("an agent lists the Claude instances, picks its default for new sub-agents and bg jobs, overrides it per start, and goes back with --reset", async () => {
    const listed = await crew(["sub", "instance"], { env });
    assert.equal(listed.code, 0, listed.stderr);
    const claudeHome = app.cfg.claudeHome;
    assert.equal(
      listed.stdout,
      [
        "New sub-agents and bg jobs start on claudeAgent (Claude) (the default; crew sub instance <name> changes it).",
        "Claude instances in T3:",
        `  claudeAgent (Claude) · profile ${claudeHome} · usage not checked yet`,
        `  claudeSub (Claude · Sub-agents) · profile ${claudeHome} · usage not checked yet`,
        "  claudeMicro1 (Claude · micro1) · own profile /srv/claude-micro1 · usage not checked yet",
        "",
      ].join("\n"),
    );
    const codex = await crew(["sub", "instance", "codexMicro1"], { env });
    assert.equal(codex.code, 1);
    assert.equal(codex.stderr, "crew: codexMicro1 is a codex instance, and Crew runs sub-agents and bg jobs on Claude models: pick a Claude instance (claudeAgent, claudeSub, claudeMicro1)\n");
    const unknown = await crew(["sub", "instance", "claudeMicro2"], { env });
    assert.equal(unknown.stderr, "crew: T3 has no provider instance claudeMicro2; its Claude instances: claudeAgent, claudeSub, claudeMicro1\n");
    assert.equal(app.store.agent("alpha")!.sub_provider, null, "a refused name changes nothing");
    assert.match((await crew(["sub", "instance", "claudeSub", "claudeMicro2"], { env })).stderr, /^crew: T3 has no provider instance claudeMicro2;/);
    assert.equal(app.store.agent("alpha")!.sub_provider, null, "a chain with a refused name changes nothing either");
    assert.equal((await crew(["sub", "instance", "--reset", "claudeSub"], { env })).stderr, "crew: usage: crew sub instance [<name> [<next>…]|--reset]\n");
    const chain = "This agent's own chain is claudeMicro1 → claudeSub: Crew starts each one on the first whose usage limit is not reached. One the limit stops goes on at once on the next, and stays there until that one's limit runs out too; one started with --instance never moves.";
    assert.equal((await crew(["sub", "instance", "claudeMicro1", "claudeSub"], { env })).stdout, `new sub-agents and bg jobs start on claudeMicro1 (Claude · micro1). ${chain} The ones already started on one of these follow the chain too.\n`);
    assert.ok((await crew(["sub", "instance"], { env })).stdout.startsWith(`New sub-agents and bg jobs start on claudeMicro1 (Claude · micro1), chosen with crew sub instance. The configured default is claudeAgent. Use crew sub instance --reset to resolve eligible routes again. ${chain}\nClaude instances in T3:\n`));
    assert.match((await crew(["status"], { env })).stdout, /; new ones and bg jobs start on claudeMicro1 · own chain claudeMicro1 → claudeSub\n/);

    const set = await crew(["sub", "instance", "claudeMicro1"], { env });
    assert.equal(set.stdout, "new sub-agents and bg jobs start on claudeMicro1 (Claude · micro1); the ones already started stay where they are (crew sub switch <id> claudeMicro1 moves one)\n");
    assert.equal(app.store.agent("alpha")!.sub_provider, "claudeMicro1");
    assert.match((await crew(["sub", "instance"], { env })).stdout, /^New sub-agents and bg jobs start on claudeMicro1 \(Claude · micro1\), chosen with crew sub instance\. The configured default is claudeAgent\. Use crew sub instance --reset to resolve eligible routes again\.\n/);
    assert.match((await crew(["status"], { env })).stdout, /\nSub-agents: 0 open \(0 running\), 0 finished; new ones and bg jobs start on claudeMicro1\n/);

    assert.equal((await crew(["sub", "start", "--title", "Разметка", "--task", "label"], { env, input: "Размечай задачи." })).code, 0);
    assert.equal((await crew(["bg", "Проверь", "лимиты"], { env })).code, 0);
    assert.equal((await crew(["bg", "--instance", "claudeSub", "--model", "opus", "Сверь", "отчёт"], { env })).code, 0);
    assert.equal((await crew(["sub", "start", "--title", "Личное", "--instance=claudeSub"], { env, input: "Сделай на личной." })).code, 0);
    const refused = await crew(["sub", "start", "--title", "Кодекс", "--instance", "codexMicro1"], { env, input: "x" });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^crew: codexMicro1 is a codex instance/);
    await app.subs.idle("alpha");
    assert.deepEqual(["Разметка", "Проверь лимиты", "Сверь отчёт", "Личное"].map((title) => [title, startInput(title).provider, startInput(title).model]), [
      ["Разметка", "claudeMicro1", "claude-opus-5-6"],
      ["Проверь лимиты", "claudeMicro1", "claude-sonnet-5-6"],
      ["Сверь отчёт", "claudeSub", "claude-opus-5-6"],
      ["Личное", "claudeSub", "claude-opus-5-6"],
    ]);
    assert.ok(startInput("Разметка").message.includes(`Rules apply. ${OWN_LINE}\n`), "a sub-agent on its own Claude profile is told to read the global rules");
    assert.ok(startInput("Личное").message.includes("Rules apply.\n"), "one on the default profile is not");
    assert.ok(!startInput("Личное").message.includes(OWN_LINE));
    assert.equal(app.fake.calls.some((c) => c.kind === "start" && c.input.title === "Кодекс"), false);
    const list = (await crew(["sub", "list"], { env })).stdout;
    assert.match(list, / · on claudeMicro1 · .*«Разметка»/);
    assert.match(list, / · on claudeSub · .*«Личное»/);

    const reset = await crew(["sub", "instance", "--reset"], { env });
    assert.equal(reset.stdout, "back to the default: new sub-agents and bg jobs start on claudeAgent (Claude)\n");
    assert.equal(app.store.agent("alpha")!.sub_provider, null);
    for (const sub of app.store.activeSubs("alpha")) app.subs.mark("alpha", sub.thread_id, "stopped");
  });

  test("switch moves an idle sub-agent to another instance with its model and effort, and refuses what it cannot move, a running turn included", async () => {
    await crew(["sub", "instance", "claudeMicro1"], { env });
    const start = await crew(["sub", "start", "--title", "Конвейер", "--task", "conveyor"], { env, input: "Запусти конвейер." });
    const placeholder = start.stdout.split(" ")[0]!;
    const job = await crew(["bg", "Посмотри", "очередь"], { env });
    await app.subs.idle("alpha");
    const id = app.subs.resolve("alpha", placeholder).thread_id;
    const bg = app.subs.resolve("alpha", job.stdout.split(" ")[0]!).thread_id;
    app.fake.reply(id, "Конвейер запущен.");
    await app.supervisor.poll();

    const moved = await crew(["sub", "switch", id.slice(0, 8), "claudeSub"], { env });
    assert.equal(moved.code, 0, moved.stderr);
    assert.equal(moved.stdout, `${id} «Конвейер» moved from claudeMicro1 (Claude · micro1) to claudeSub (Claude · Sub-agents); its next message runs there and carries its rules, its brief, your messages and its last reports again, since the rest of its context stays behind\n`);
    assert.deepEqual(app.fake.selectionSets.at(-1), { threadId: id, selection: { instanceId: "claudeSub", model: "claude-opus-5-6", options: [{ id: "effort", value: "xhigh" }] } });
    assert.equal(app.store.sub(id)!.provider, "claudeSub");
    assert.match((await crew(["sub", "list"], { env })).stdout, new RegExp(`${id} · active · idle, waits for a message · task conveyor · on claudeSub · `));
    assert.equal((await crew(["sub", "switch", id, "claudeSub"], { env })).stdout, `${id} «Конвейер» already runs on claudeSub (Claude · Sub-agents)\n`);

    const count = app.fake.selectionSets.length;
    const running = await crew(["sub", "switch", bg, "claudeSub"], { env });
    assert.equal(running.code, 1);
    assert.equal(running.stderr, `crew: ${bg} «Посмотри очередь» is running a turn on claudeMicro1 (Claude · micro1), and T3 moves a thread to another instance only between turns: switch it when this turn ends.\n`);
    assert.equal(app.store.sub(bg)!.provider, "claudeMicro1");
    await assert.rejects(app.fake.setSelection(bg, { instanceId: "claudeSub", model: "claude-sonnet-5-6", options: [] }), /has an active turn/);

    assert.equal((await crew(["sub", "switch", id, "codexMicro1"], { env })).code, 1);
    app.fake.failNextSelection = "thread busy";
    const failed = await crew(["sub", "switch", id, "claudeMicro1"], { env });
    assert.equal(failed.stderr, `crew: T3 did not move ${id} to claudeMicro1: thread busy\n`);
    assert.equal(app.store.sub(id)!.provider, "claudeSub", "a refused switch keeps the instance");
    app.subs.mark("alpha", id, "done");
    assert.equal((await crew(["sub", "switch", id, "claudeMicro1"], { env })).stderr, `crew: ${id} «Конвейер» is done: there is nothing to switch.\n`);
    assert.equal(app.fake.selectionSets.length, count);
    for (const args of [["sub", "switch"], ["sub", "switch", id], ["sub", "switch", id, "claudeSub", "extra"]]) assert.equal((await crew(args, { env })).stderr, "crew: usage: crew sub switch <id> <instance>\n");
    app.subs.mark("alpha", bg, "stopped");
  });
});
