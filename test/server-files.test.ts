import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { type AgentConfig, fileRoots, loadConfig } from "../server/config.ts";
import { checkPath, expandPath, type FilePolicy, filePolicy, handleServerFile, handleServerWorkspace, homeDisplay, parseRange, policyFromConfig } from "../server/serverFiles.ts";
import { fixture, makeApp, png, tempDir, type TestApp } from "./helpers.ts";

type Reply = { status: number; headers: IncomingHttpHeaders; body: Buffer };

function call(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.headers ?? {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

function versionOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

function query(path: string): string {
  return `?path=${encodeURIComponent(path)}`;
}

function serve(policy: FilePolicy | null, log: { kind: string; detail: unknown }[] = []): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://crew.local");
    const opts = { allowedOrigins: ["https://crew.example.ts.net:8443"], log: (kind: string, detail: unknown) => log.push({ kind, detail }) };
    if (url.pathname === "/api/fs/workspace") return handleServerWorkspace(policy, req, res, opts);
    void handleServerFile(policy, req, res, url, { raw: url.pathname === "/api/fs/raw", ...opts });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port })));
}

const PEM_HEADER = ["-----BEGIN", "OPENSSH PRIVATE KEY-----"].join(" ");
const PGP_HEADER = ["-----BEGIN PGP", "PRIVATE KEY BLOCK-----"].join(" ");
const MB = 1024 * 1024;
const isRoot = process.getuid?.() === 0;

describe("server files", () => {
  let root: string;
  let home: string;
  let outside: string;
  let temp: string;
  let policy: FilePolicy;
  let server: Server;
  let port: number;
  const log: { kind: string; detail: unknown }[] = [];
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const info = async (path: string, headers: Record<string, string> = {}) => {
    const reply = await call(port, `/api/fs${query(path)}`, { headers });
    return { status: reply.status, json: JSON.parse(reply.body.toString("utf8")) };
  };
  const raw = (path: string, opts: { method?: string; headers?: Record<string, string>; extra?: string } = {}) => call(port, `/api/fs/raw${query(path)}${opts.extra ?? ""}`, opts);
  const save = async (path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) => {
    const reply = await call(port, `/api/fs${query(path)}`, { method: "PUT", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    return { status: reply.status, json: JSON.parse(reply.body.toString("utf8")) };
  };
  const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4, 5, 6]);

  before(async () => {
    root = realpathSync(tempDir("crew-fs-"));
    home = join(root, "home");
    outside = join(root, "outside");
    temp = join(root, "tmp");
    put(join(home, "notes/readme.md"), "# Plan\n\nSee [x](./x.md).\n");
    put(join(home, "notes/plain.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("первая строка\nsecond\n")]));
    put(join(home, "notes/shot.png"), png(640, 480));
    const bmp = Buffer.alloc(54);
    bmp.write("BM", 0, "latin1");
    bmp.writeUInt32LE(40, 14);
    put(join(home, "notes/old.bmp"), bmp);
    put(join(home, "notes/song.mp3"), mp3);
    put(join(home, "notes/clip.mp4"), readFileSync(resolve(import.meta.dirname, "fixtures/video/clip.mp4")));
    put(join(home, "notes/turned.mov"), readFileSync(resolve(import.meta.dirname, "fixtures/video/portrait.mov")));
    put(join(home, "notes/named.mp4"), "not a video, only named like one\n");
    put(join(home, "notes/doc.pdf"), Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from([0, 1, 2, 0xff])]));
    put(join(home, "notes/renamed-pdf.bin"), Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from([0, 0xff])]));
    put(join(home, "notes/fake.pdf"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
    put(join(home, "notes/archive.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
    put(join(home, "notes/latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    put(join(home, "notes/pic.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>\n');
    put(join(home, "notes/page.html"), "<!doctype html><script>alert(1)</script>\n");
    put(join(home, "notes/data.json"), '{"a":1}\n');
    put(join(home, "notes/empty.txt"), "");
    put(join(home, "notes/it's (draft).md"), "draft\n");
    put(join(home, "notes/big.log"), `${"x".repeat(99)}\n`.repeat(11000));
    put(join(home, "notes/wide.txt"), `a${"ж".repeat(MB / 2)}`);
    put(join(home, "notes/key-notes.txt"), `my key:\n${PEM_HEADER}\nb3BlbnNzaC1rZXktdjEAAAAA\n`);
    put(join(home, "notes/pgp.md"), `${PGP_HEADER}\n\nlQOYBF\n`);
    put(join(home, "notes/config.json"), `{ "private_key": "${["-----BEGIN", "PRIVATE KEY-----"].join(" ")}\\nMIIEvQIBADANBg" }\n`);
    put(join(home, "notes/key.mp3"), `${PEM_HEADER}\nAAAA\n`);
    put(join(home, "notes/pem-doc.md"), `A key file starts with \`${PGP_HEADER}\` and is never opened.\n`);
    put(join(home, "notes/locked.txt"), "locked\n");
    chmodSync(join(home, "notes/locked.txt"), 0o000);
    execFileSync("mkfifo", [join(home, "notes/pipe")]);
    put(join(home, ".ssh/id_rsa"), "secret\n");
    put(join(home, ".ssh/config"), "Host x\n");
    put(join(home, "work/voice.txt"), "eleven\n");
    put(join(outside, "x.txt"), "outside\n");
    put(join(temp, "report.md"), "# Report\n");
    put(join(home, "project/README.md"), "# Project\n");
    put(join(home, "project/.env"), "TOKEN=1\n");
    put(join(home, "project/.env.example"), "TOKEN=\n");
    put(join(home, "project/.git/config"), "[core]\n");
    put(join(home, "project/.github/workflows/x.yml"), "on: push\n");
    put(join(home, "project/.claude/CLAUDE.md"), "# Rules\n");
    put(join(home, "project/.claude/settings.json"), "{}\n");
    put(join(home, "project/.claude/.credentials.json"), "{}\n");
    put(join(home, "project/.claude/work/shot.png"), png(640, 480));
    put(join(home, "project/.claude/work/page.html"), "<!doctype html><p>Sample</p>\n");
    put(join(home, "project/.claude/work/data.json"), '{"a":1}\n');
    put(join(home, "project/.claude/work/doc.pdf"), Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from([0, 1, 2, 0xff])]));
    put(join(home, "project/.claude/work/clip.mp4"), readFileSync(resolve(import.meta.dirname, "fixtures/video/clip.mp4")));
    put(join(home, "project/.claude/work/pem.txt"), `${PEM_HEADER}\nAAAA\n`);
    put(join(home, ".claude/skills/x/data.json"), "{}\n");
    symlinkSync(join(home, ".claude/skills/x/data.json"), join(home, "project/.claude/work/home-link.json"));
    symlinkSync(join(home, ".claude"), join(home, "project/claude-home"));
    put(join(home, ".t3/userdata/statev2.sqlite"), Buffer.from([0x53, 0x51, 0, 0]));
    put(join(home, ".t3/worktrees/w/README.md"), "# Worktree\n");
    symlinkSync(join(home, ".ssh/id_rsa"), join(home, "notes/to-ssh"));
    symlinkSync(join(home, "work/voice.txt"), join(home, "notes/voice-link.txt"));
    symlinkSync(join(outside, "x.txt"), join(home, "notes/to-outside.txt"));
    symlinkSync(outside, join(home, "notes/outside-dir"));
    symlinkSync(join(home, "notes/nothing.txt"), join(home, "notes/dangling.txt"));
    symlinkSync(join(home, ".t3/userdata/statev2.sqlite"), join(home, "project/db-link"));
    symlinkSync(join(home, "project/.env"), join(home, "notes/env-link.txt"));
    symlinkSync(join(home, "notes/readme.md"), join(home, "project/linked.md"));
    policy = filePolicy({
      home,
      roots: [home, temp, join(home, "project")],
      openFolders: [join(home, "project"), join(home, ".hidden/open"), join(home, ".t3/worktrees"), join(home, ".t3/userdata/attachments"), join(home, ".t3/projects/talkable"), join(home, "state/shared")],
      closedFolders: [join(home, ".t3"), join(home, "state")],
      secretFiles: [join(home, "work/voice.txt")],
      projectFolders: [join(home, "project"), join(home, "code"), join(home, ".t3/worktrees")],
      agentHomes: [join(home, "code/account/.claude")],
    });
    ({ server, port } = await serve(policy, log));
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  test("markdown and text come with their text, the BOM dropped; SVG, HTML and JSON are text; ~ is the home folder", async () => {
    const md = await info("~/notes/readme.md");
    assert.equal(md.status, 200);
    const path = join(home, "notes/readme.md");
    assert.deepEqual({ ...md.json, modifiedAt: "" }, {
      ok: true,
      path,
      display: "~/notes/readme.md",
      name: "readme.md",
      size: 25,
      modifiedAt: "",
      kind: "markdown",
      mime: "text/plain; charset=utf-8",
      raw: `/api/fs/raw?path=${encodeURIComponent(path)}`,
      text: "# Plan\n\nSee [x](./x.md).\n",
      truncated: false,
      editable: true,
      version: versionOf("# Plan\n\nSee [x](./x.md).\n"),
    });
    assert.match(md.json.modifiedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal((await info(`${home}/notes/../notes//readme.md`)).json.path, path);
    const plain = await info("~/notes/plain.txt");
    assert.deepEqual([plain.json.kind, plain.json.text, plain.json.editable, plain.json.version], ["text", "первая строка\nsecond\n", undefined, undefined]);
    for (const name of ["pic.svg", "page.html", "data.json", "empty.txt"]) {
      const file = await info(`~/notes/${name}`);
      assert.deepEqual([name, file.json.kind, file.json.mime, file.json.truncated], [name, "text", "text/plain; charset=utf-8", false]);
    }
    assert.equal((await info("~/notes/empty.txt")).json.text, "");
  });

  test("pictures from the bytes with their size, audio and video by extension, anything else a file; a PDF is a file of type application/pdf from its bytes", async () => {
    const shot = await info("~/notes/shot.png");
    assert.deepEqual([shot.json.kind, shot.json.mime, shot.json.width, shot.json.height, shot.json.text], ["image", "image/png", 640, 480, undefined]);
    const bmp = await info("~/notes/old.bmp");
    assert.deepEqual([bmp.json.kind, bmp.json.mime, bmp.json.width], ["image", "image/bmp", undefined]);
    const song = await info("~/notes/song.mp3");
    assert.deepEqual([song.json.kind, song.json.mime, song.json.size, song.json.text], ["audio", "audio/mpeg", mp3.length, undefined]);
    const pdf = await info("~/notes/doc.pdf");
    assert.deepEqual([pdf.json.kind, pdf.json.mime, pdf.json.text, pdf.json.editable], ["file", "application/pdf", undefined, undefined]);
    const clip = await info("~/notes/clip.mp4");
    assert.deepEqual([clip.json.kind, clip.json.mime, clip.json.text], ["video", "video/mp4", undefined]);
    assert.deepEqual([(await info("~/notes/turned.mov")).json.kind, (await info("~/notes/turned.mov")).json.mime], ["video", "video/quicktime"]);
    assert.equal((await info("~/notes/named.mp4")).json.kind, "text", "a text file named .mp4 stays text");
    assert.deepEqual([(await info("~/notes/renamed-pdf.bin")).json.mime, (await info("~/notes/fake.pdf")).json.mime], ["application/pdf", "application/octet-stream"]);
    for (const name of ["archive.zip", "latin1.txt"]) {
      const file = await info(`~/notes/${name}`);
      assert.deepEqual([name, file.json.kind, file.json.mime, file.json.text], [name, "file", "application/octet-stream", undefined]);
    }
  });

  test("a text over 1 MB is cut after the last line break inside its first MB and marked truncated", async () => {
    const big = await info("~/notes/big.log");
    assert.equal(big.json.kind, "text");
    assert.equal(big.json.truncated, true);
    assert.equal(big.json.size, 1100000);
    assert.equal(big.json.text.length, Math.floor(MB / 100) * 100);
    assert.ok(big.json.text.endsWith("x\n"));
    const wide = await info("~/notes/wide.txt");
    assert.equal(wide.json.kind, "text", "a character cut at the 1 MB mark does not make it binary");
    assert.equal(wide.json.truncated, true);
    assert.equal(wide.json.text, `a${"ж".repeat(MB / 2 - 1)}`);
  });

  test("every refusal has its status, reason and sentence", async () => {
    const invalid = { ok: false, reason: "invalid", error: "Crew opens files by their full path, starting with / or ~/." };
    for (const asked of ["", "notes/readme.md", "./readme.md", "~user/x", "/tmp/a\0b", `/${"a".repeat(4096)}`]) {
      const reply = await info(asked);
      assert.deepEqual([asked.slice(0, 20), reply.status, reply.json], [asked.slice(0, 20), 400, invalid]);
    }
    const none = await call(port, "/api/fs");
    assert.deepEqual([none.status, JSON.parse(none.body.toString()).reason], [400, "invalid"]);
    assert.deepEqual(await info(join(outside, "x.txt")), {
      status: 403,
      json: { ok: false, reason: "outside", error: `Crew opens files only inside ~ and ${temp}.`, path: join(outside, "x.txt"), display: join(outside, "x.txt") },
    });
    assert.deepEqual(await info("~/.ssh/id_rsa"), {
      status: 403,
      json: { ok: false, reason: "denied", error: "Crew doesn’t open this file: it may hold a key, a token or a password.", path: join(home, ".ssh/id_rsa"), display: "~/.ssh/id_rsa" },
    });
    assert.deepEqual(await info("~/notes/nothing.md"), {
      status: 404,
      json: { ok: false, reason: "missing", error: "There is no such file on the server.", path: join(home, "notes/nothing.md"), display: "~/notes/nothing.md" },
    });
    assert.deepEqual(await info("~/notes/"), {
      status: 400,
      json: { ok: false, reason: "folder", error: "This is a folder, not a file.", path: join(home, "notes"), display: "~/notes" },
    });
    assert.deepEqual((await info("~")).json.reason, "folder");
    assert.deepEqual(await info("~/notes/readme.md/x"), {
      status: 404,
      json: { ok: false, reason: "missing", error: "There is no such file on the server.", path: join(home, "notes/readme.md/x"), display: "~/notes/readme.md/x" },
    });
    if (!isRoot) {
      assert.deepEqual(await info("~/notes/locked.txt"), {
        status: 403,
        json: { ok: false, reason: "unreadable", error: "Crew can’t read this file.", path: join(home, "notes/locked.txt"), display: "~/notes/locked.txt" },
      });
    }
  });

  test("a FIFO is unreadable on both endpoints and never blocks", { timeout: 5000 }, async () => {
    const reply = await info("~/notes/pipe");
    assert.deepEqual([reply.status, reply.json.reason], [403, "unreadable"]);
    const bytes = await raw("~/notes/pipe");
    assert.deepEqual([bytes.status, JSON.parse(bytes.body.toString()).reason], [403, "unreadable"]);
  });

  test("with no policy opening is off", async () => {
    const off = await serve(null);
    try {
      for (const path of ["/api/fs", "/api/fs/raw"]) {
        const reply = await call(off.port, `${path}${query("~/notes/readme.md")}`);
        assert.equal(reply.status, 403);
        assert.deepEqual(JSON.parse(reply.body.toString()), { ok: false, reason: "off", error: "Opening server files is turned off on this server." });
      }
    } finally {
      await new Promise<void>((resolve) => off.server.close(() => resolve()));
    }
  });

  test("a symlink is judged by its target: a key, a secret file, outside the roots, a closed folder, dangling", async () => {
    const reason = async (path: string) => (await info(path)).json.reason;
    assert.equal(await reason("~/notes/to-ssh"), "denied");
    assert.equal(await reason("~/notes/voice-link.txt"), "denied");
    assert.equal(await reason("~/notes/env-link.txt"), "denied");
    assert.equal(await reason("~/project/db-link"), "denied");
    assert.equal(await reason("~/notes/to-outside.txt"), "outside");
    assert.equal(await reason("~/notes/outside-dir/x.txt"), "outside");
    assert.equal(await reason("~/notes/dangling.txt"), "missing");
    const linked = await info("~/project/linked.md");
    assert.deepEqual([linked.json.ok, linked.json.path, linked.json.name, linked.json.kind], [true, join(home, "project/linked.md"), "linked.md", "markdown"]);
    assert.equal((await raw("~/notes/to-ssh")).status, 403);
  });

  test("hidden parts: denied unless a known safe name, .github, Markdown in .claude/.codex, an ordinary file in a subfolder of a project's .claude/.codex, or below an open folder", () => {
    const check = (path: string) => checkPath(policy, join(home, path));
    const table: [string, string | null][] = [
      ["project/README.md", null],
      ["project/.env", "denied"],
      ["project/.env.local", "denied"],
      ["project/.env.example", null],
      ["project/.env.sample", null],
      ["project/.env.template", null],
      ["project/.git/config", "denied"],
      ["project/.git/HEAD", "denied"],
      ["project/.github/workflows/x.yml", null],
      ["project/.claude/CLAUDE.md", null],
      ["project/.claude/skills/x/SKILL.md", null],
      ["project/.codex/AGENTS.markdown", null],
      ["project/.claude/settings.json", "denied"],
      ["project/.claude/settings.local.json", "denied"],
      ["project/.claude/.credentials.json", "denied"],
      ["project/.claude/projects/p/abc.jsonl", "denied"],
      ["project/.claude/.hidden.md", "denied"],
      ["project/.codex/auth.json", "denied"],
      ["project/.vscode/settings.json", "denied"],
      ["project/.gitignore/x", "denied"],
      [".claude/CLAUDE.md", null],
      [".claude/projects/-home-x/memory/MEMORY.md", null],
      [".claude/settings.json", "denied"],
      [".claude/work/shot.png", "denied"],
      [".claude/plugins/x/data.json", "denied"],
      [".codex/log/tui.log", "denied"],
      ["notes/.claude/work/shot.png", "denied"],
      ["code/account/.claude/work/shot.png", "denied"],
      ["code/account/.claude/CLAUDE.md", null],
      [".ssh/config", "denied"],
      [".npmrc", "denied"],
      [".netrc", "denied"],
      [".bash_history", "denied"],
      [".config/other/a.md", "denied"],
      [".hidden/other.md", "denied"],
      [".hidden/open/docs/a.md", null],
      [".hidden/open/.github/ci.yml", null],
      [".hidden/open/.cache/x.txt", "denied"],
      [".hidden/open/.env", "denied"],
      [".hidden/open/sub/.git/config", "denied"],
      [".hidden/opener/a.md", "denied"],
    ];
    for (const name of [".gitignore", ".gitattributes", ".gitmodules", ".editorconfig", ".dockerignore", ".npmignore", ".prettierrc", ".prettierrc.json", ".eslintrc.cjs", ".nvmrc", ".node-version", ".tool-versions", ".env.example"]) {
      table.push([`notes/${name}`, null], [`notes/${name}/x`, "denied"]);
    }
    assert.deepEqual(
      table.map(([path]) => [path, check(path)]),
      table,
    );
  });

  test("in a project's .claude and .codex ordinary files of the subfolders open; keys, settings with secrets, the tool's own state and what lies beside the settings stay closed", () => {
    const check = (path: string) => checkPath(policy, join(home, path));
    const open = [
      "work/qa/case-1/samples/1-first-desktop.png",
      "work/qa/case-1/samples/1-first.html",
      "work/qa/case-1/samples/samples.json",
      "work/report.pdf",
      "work/run.log",
      "work/clip.mp4",
      "work/song.mp3",
      "work/archive.zip",
      "work/Dockerfile",
      "work/design-tokens.json",
      "work/tokens.css",
      "work/secret-cards.png",
      "work/reset-password/before.png",
      "work/reset-password.html",
      "work/settings-page.html",
      "work/projects/list.json",
      "specs/bw-1/flow.svg",
      "skills/x/SKILL.md.bak-2026-12-01",
      "skills/x/run.sh",
      "worktrees/w/src/app.ts",
      "tokens/README.md",
      "projects/p/memory/MEMORY.md",
    ];
    const closed = [
      "shot.png",
      "history.jsonl",
      "config.toml",
      "settings.json.bak",
      "work/.env",
      "work/.env.local",
      "work/.hub",
      "work/.git/config",
      "work/.cache/x.png",
      "work/prod.env",
      "work/prod.env.local",
      "work/prod.env.bak",
      "work/server.pem",
      "work/server.pem.old",
      "work/id_ed25519",
      "work/auth.json",
      "work/auth.json.bak-2026-12-01",
      "work/credentials.json~",
      "work/bot-token",
      "work/bot-token.bak",
      "work/bot-token.json",
      "work/access_tokens.yaml",
      "work/client-secret.txt",
      "work/passwords.txt",
      "work/api-key.txt",
      "work/apiKeys.json",
      "backup/settings.json",
      "backup/settings.local.json",
      "backup/settings.local.json.bak",
      "backup/claude-settings.json",
      "backup/mcp.json",
      "backup/claude.json",
      "backup/config.toml",
      "secrets/shot.png",
      "secrets/README.md",
      "Keys/shot.png",
      "secret/x.txt",
      "work/tokens/x.txt",
      "work/password/x.txt",
      "projects/p/abc.jsonl",
      "sessions/1.json",
      "archived_sessions/a.jsonl",
      "file-history/a/b.ts",
      "shell-snapshots/snapshot.sh",
      "shell_snapshots/snapshot.sh",
      "ide/1234.lock",
      "worktrees/w/.env",
      "worktrees/w/.claude/settings.json",
      "worktrees/w/.claude/shot.png",
    ];
    for (const folder of ["project/.claude", "project/.codex", "code/app/.claude", ".t3/worktrees/w/b/.claude", "project/.claude/worktrees/w/.claude"]) {
      assert.deepEqual(open.filter((path) => check(`${folder}/${path}`) !== null), [], folder);
      assert.deepEqual(closed.filter((path) => check(`${folder}/${path}`) !== "denied"), [], folder);
    }
    const homeProject = filePolicy({ home, roots: [home], projectFolders: [home] });
    assert.deepEqual([".claude/work/a.png", ".codex/work/a.png", "app/.claude/work/a.png"].map((path) => checkPath(homeProject, join(home, path))), ["denied", "denied", null]);
  });

  test("a picture, HTML, JSON, PDF and video in a project's .claude open as anywhere; a private key in a text and a link into the home folder's .claude do not", async () => {
    const at = "~/project/.claude/work";
    const kinds = await Promise.all(["shot.png", "page.html", "data.json", "doc.pdf", "clip.mp4"].map(async (name) => (await info(`${at}/${name}`)).json));
    assert.deepEqual(kinds.map((json) => [json.kind, json.mime]), [["image", "image/png"], ["text", "text/plain; charset=utf-8"], ["text", "text/plain; charset=utf-8"], ["file", "application/pdf"], ["video", "video/mp4"]]);
    assert.equal((await raw(`${at}/shot.png`)).status, 200);
    for (const path of [`${at}/pem.txt`, `${at}/home-link.json`, "~/project/claude-home/skills/x/data.json", "~/project/.claude/settings.json", "~/.claude/skills/x/data.json"]) {
      assert.deepEqual([(await info(path)).json.reason, (await raw(path)).status], ["denied", 403], path);
    }
  });

  test("a closed folder like T3's home is denied, hidden or not, except its open subfolders: worktrees, attachments, projects", () => {
    const table: [string, string | null][] = [
      [".t3/userdata/statev2.sqlite", "denied"],
      [".t3/userdata/attachments/thread/a.png", null],
      [".t3/userdata/other/a.png", "denied"],
      [".t3/worktrees/w/README.md", null],
      [".t3/worktrees/w/.git", "denied"],
      [".t3/worktrees/w/.github/x.yml", null],
      [".t3/projects/talkable/notes.md", null],
      [".t3/projects/other/notes.md", "denied"],
      [".t3/logs/server.log", "denied"],
      [".t3/settings.json", "denied"],
      [".t3", "denied"],
      ["state/db.sqlite", "denied"],
      ["state/logs/a.md", "denied"],
      ["state", "denied"],
      ["state/shared/a.md", null],
      ["state/shared", null],
      ["stateful/a.md", null],
    ];
    assert.deepEqual(
      table.map(([path]) => [path, checkPath(policy, join(home, path))]),
      table,
    );
  });

  test("keys, tokens and passwords are denied by name everywhere; names that only look alike are not", () => {
    const denied = [
      "keys/readme.md",
      "Keys/a.txt",
      "secrets/a.md",
      "credentials/x.json",
      "server.key",
      "cert.PEM",
      "AuthKey_ABC123.p8",
      "a.p12",
      "a.pfx",
      "putty.ppk",
      "store.jks",
      "release.keystore",
      "db.kdbx",
      "x.gpg",
      "x.pgp",
      "x.asc",
      "vpn.ovpn",
      "prod.env",
      ".env",
      "id_rsa",
      "id_rsa.pub",
      "id_dsa",
      "id_ecdsa",
      "id_ed25519",
      "id_ed25519.pub",
      "authorized_keys",
      "authorized_keys2",
      "known_hosts",
      "known_hosts.old",
      "credential",
      "credentials",
      "credentials.json",
      "Credentials.YAML",
      "secret",
      "secrets",
      "secrets.yaml",
      "secret.toml",
      "secrets.ini",
      "secrets.txt",
      "credentials.env",
      "google-credentials.json",
      "aws_credentials.yml",
      "app.credential.ini",
      ".credentials.json",
      "token",
      "tokens",
      "tokens.json",
      "token.txt",
      "tokens.yaml",
      "token.yml",
      "cli-token",
      "github_token",
      "refresh.tokens",
      "api.secret",
      "app.secrets",
      "client_secret.json",
      "client_secret_123.apps.googleusercontent.com.json",
      "service-account.json",
      "service-account-prod.json",
      "service_account.json",
      "auth.json",
      "aws-credentials",
      "mysecret",
      "SecretKey",
      "api_token_prod",
      "slack-token-backup",
      "Credential_store",
    ];
    const allowed = ["Makefile", "README", "LICENSE", "tokens.ts", "secret-cards.md", "SecretCard.tsx", "keys.ts", "credentials-guide.md", "token-usage.md", "tokenizer.ts", "design-tokens.css", "secretary.txt", "keyboard.ts", "monkey.json", "environment.ts", "auth.json.md", "service-account.md", "keystore-notes.md", "credentials.md", "token.ts"];
    for (const folder of ["project", "notes"]) {
      assert.deepEqual(
        denied.map((name) => [name, checkPath(policy, join(home, folder, name))]),
        denied.map((name) => [name, "denied"]),
      );
      assert.deepEqual(
        allowed.map((name) => [name, checkPath(policy, join(home, folder, name))]),
        allowed.map((name) => [name, null]),
      );
    }
  });

  test("Crew's own secret files and /proc, /sys, /dev are denied; the rest of the roots are open", async () => {
    assert.equal((await info("~/work/voice.txt")).json.reason, "denied");
    assert.equal((await raw("~/work/voice.txt")).status, 403);
    assert.equal(checkPath(policy, join(home, "work/other.txt")), null);
    const everything = filePolicy({ home, roots: ["/"] });
    assert.deepEqual(
      ["/proc/self/environ", "/sys/kernel/x", "/dev/null", "/proc", "/etc/hostname", "/devices/a.md"].map((path) => checkPath(everything, path)),
      ["denied", "denied", "denied", "denied", null, null],
    );
    const report = await info(join(temp, "report.md"));
    assert.deepEqual([report.json.ok, report.json.display], [true, join(temp, "report.md")]);
  });

  test("a text whose first MB holds a private key is denied on both endpoints, whatever its name; a doc that only names the header is not", async () => {
    for (const name of ["key-notes.txt", "pgp.md", "config.json", "key.mp3"]) {
      const reply = await info(`~/notes/${name}`);
      assert.deepEqual([name, reply.status, reply.json.reason], [name, 403, "denied"]);
      const bytes = await raw(`~/notes/${name}`);
      assert.deepEqual([name, bytes.status, JSON.parse(bytes.body.toString()).reason], [name, 403, "denied"]);
    }
    assert.equal((await info("~/notes/pem-doc.md")).json.kind, "markdown");
  });

  test("raw serves text as plain text inline, downloads on request and for other files, never sniffed or scripted", async () => {
    const page = await raw("~/notes/page.html");
    assert.equal(page.status, 200);
    assert.equal(page.headers["content-type"], "text/plain; charset=utf-8");
    assert.equal(page.headers["content-disposition"], "inline; filename*=UTF-8''page.html");
    assert.equal(page.headers["x-content-type-options"], "nosniff");
    assert.match(String(page.headers["content-security-policy"]), /^sandbox/);
    assert.equal(page.headers["cache-control"], "private, no-cache");
    assert.equal(page.headers["accept-ranges"], "bytes");
    assert.match(String(page.headers.etag), /^"[0-9a-z]+-[0-9a-z]+"$/);
    assert.equal(page.body.toString(), "<!doctype html><script>alert(1)</script>\n");
    assert.equal((await raw("~/notes/pic.svg")).headers["content-type"], "text/plain; charset=utf-8");
    assert.equal((await raw("~/notes/page.html", { extra: "&download=1" })).headers["content-disposition"], "attachment; filename*=UTF-8''page.html");
    const pdf = await raw("~/notes/doc.pdf");
    assert.deepEqual([pdf.headers["content-type"], pdf.headers["content-disposition"]], ["application/pdf", "attachment; filename*=UTF-8''doc.pdf"]);
    assert.match(String(pdf.headers["content-security-policy"]), /^sandbox/);
    const zip = await raw("~/notes/archive.zip");
    assert.deepEqual([zip.headers["content-type"], zip.headers["content-disposition"]], ["application/octet-stream", "attachment; filename*=UTF-8''archive.zip"]);
    assert.match(String(zip.headers["content-security-policy"]), /^sandbox/);
    const shot = await raw("~/notes/shot.png");
    assert.deepEqual([shot.headers["content-type"], shot.headers["content-disposition"]], ["image/png", "inline; filename*=UTF-8''shot.png"]);
    const clip = await raw("~/notes/clip.mp4", { headers: { range: "bytes=0-7" } });
    assert.deepEqual([clip.status, clip.headers["content-type"], clip.headers["content-disposition"], clip.body.toString("latin1", 4, 8)], [206, "video/mp4", "inline; filename*=UTF-8''clip.mp4", "ftyp"], "a video plays in place and seeks by ranges");
    assert.deepEqual(shot.body, png(640, 480));
    assert.equal((await raw("~/notes/it's (draft).md")).headers["content-disposition"], "inline; filename*=UTF-8''it%27s%20%28draft%29.md");
    const etag = String(page.headers.etag);
    assert.equal((await raw("~/notes/page.html", { headers: { "if-none-match": etag } })).status, 304);
    const refused = await raw("~/.ssh/id_rsa");
    assert.deepEqual([refused.status, refused.headers["content-type"], JSON.parse(refused.body.toString()).reason], [403, "application/json; charset=utf-8", "denied"]);
    const empty = await raw("~/notes/empty.txt");
    assert.deepEqual([empty.status, empty.headers["content-length"], empty.body.length], [200, "0", 0]);
  });

  test("raw answers one byte range with 206, an unsatisfiable one with 416, and HEAD without a body", async () => {
    const size = mp3.length;
    const head = await raw("~/notes/song.mp3", { method: "HEAD" });
    assert.deepEqual([head.status, head.headers["content-type"], head.headers["content-length"], head.body.length], [200, "audio/mpeg", String(size), 0]);
    const middle = await raw("~/notes/song.mp3", { headers: { range: "bytes=2-5" } });
    assert.deepEqual([middle.status, middle.headers["content-range"], middle.headers["content-length"]], [206, `bytes 2-5/${size}`, "4"]);
    assert.deepEqual(middle.body, mp3.subarray(2, 6));
    const tail = await raw("~/notes/song.mp3", { headers: { range: "bytes=-4" } });
    assert.deepEqual([tail.status, tail.headers["content-range"]], [206, `bytes ${size - 4}-${size - 1}/${size}`]);
    assert.deepEqual(tail.body, mp3.subarray(size - 4));
    const rest = await raw("~/notes/song.mp3", { headers: { range: "bytes=10-" } });
    assert.deepEqual([rest.status, rest.body], [206, mp3.subarray(10)]);
    const past = await raw("~/notes/song.mp3", { headers: { range: "bytes=5-999" } });
    assert.deepEqual([past.status, past.headers["content-range"], past.body], [206, `bytes 5-${size - 1}/${size}`, mp3.subarray(5)]);
    const beyond = await raw("~/notes/song.mp3", { headers: { range: `bytes=${size}-` } });
    assert.deepEqual([beyond.status, beyond.headers["content-range"], beyond.body.length], [416, `bytes */${size}`, 0]);
    const headRange = await raw("~/notes/song.mp3", { method: "HEAD", headers: { range: "bytes=0-1" } });
    assert.deepEqual([headRange.status, headRange.headers["content-length"], headRange.body.length], [206, "2", 0]);
    const many = await raw("~/notes/song.mp3", { headers: { range: "bytes=0-1,4-5" } });
    assert.deepEqual([many.status, many.body.length], [200, size]);
  });

  test("parseRange reads bytes=a-b, a- and -n; ignores what it cannot read", () => {
    assert.deepEqual(parseRange("bytes=0-9", 100), { start: 0, end: 9 });
    assert.deepEqual(parseRange("bytes=90-", 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange("bytes=-500", 100), { start: 0, end: 99 });
    assert.deepEqual(parseRange("bytes=50-500", 100), { start: 50, end: 99 });
    assert.equal(parseRange("bytes=100-", 100), "unsatisfiable");
    assert.equal(parseRange("bytes=-0", 100), "unsatisfiable");
    assert.equal(parseRange("bytes=0-", 0), "unsatisfiable");
    assert.equal(parseRange(undefined, 100), null);
    assert.equal(parseRange("bytes=9-1", 100), null);
    assert.equal(parseRange("bytes=-", 100), null);
    assert.equal(parseRange("items=0-1", 100), null);
  });

  test("a cross-site request or a foreign Origin is refused on both endpoints; other methods are not allowed", async () => {
    const forbidden = { ok: false, reason: "denied", error: "forbidden" };
    for (const endpoint of ["/api/fs", "/api/fs/raw"]) {
      const path = `${endpoint}${query("~/notes/readme.md")}`;
      const refused: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }, { origin: "null" }];
      for (const headers of refused) {
        const reply = await call(port, path, { headers });
        assert.deepEqual([endpoint, reply.status, JSON.parse(reply.body.toString())], [endpoint, 403, forbidden]);
      }
      const allowed: Record<string, string>[] = [{}, { "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, { origin: "https://crew.example.ts.net:8443" }, { origin: `http://127.0.0.1:${port}` }];
      for (const headers of allowed) {
        assert.equal((await call(port, path, { headers })).status, 200);
      }
      const post = await call(port, path, { method: "POST" });
      assert.deepEqual([post.status, JSON.parse(post.body.toString())], [405, { ok: false, error: "method not allowed" }]);
    }
    assert.equal((await call(port, `/api/fs${query("~/notes/readme.md")}`, { method: "HEAD" })).status, 405);
    const rawPut = await call(port, `/api/fs/raw${query("~/notes/readme.md")}`, { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(rawPut.status, 405);
  });

  test("each answer is an event: server-file with kind, size and raw (a range past the start is not), server-file-refused with reason and path", async () => {
    log.length = 0;
    await info("~/notes/readme.md");
    await raw("~/notes/shot.png");
    await call(port, `/api/fs/raw${query("~/notes/shot.png")}`, { headers: { range: "bytes=0-9" } });
    await call(port, `/api/fs/raw${query("~/notes/shot.png")}`, { headers: { range: "bytes=10-" } });
    await call(port, `/api/fs/raw${query("~/notes/shot.png")}`, { headers: { range: "bytes=-5" } });
    await info("~/project/.env");
    await info("relative");
    await call(port, `/api/fs${query("~/notes/readme.md")}`, { headers: { "sec-fetch-site": "cross-site" } });
    assert.deepEqual(log, [
      { kind: "server-file", detail: { kind: "markdown", size: 25, raw: false } },
      { kind: "server-file", detail: { kind: "image", size: 33, raw: true } },
      { kind: "server-file", detail: { kind: "image", size: 33, raw: true } },
      { kind: "server-file-refused", detail: { reason: "denied", path: join(home, "project/.env") } },
      { kind: "server-file-refused", detail: { reason: "invalid", path: "relative" } },
      { kind: "server-file-refused", detail: { reason: "forbidden", path: "~/notes/readme.md" } },
    ]);
  });

  test("PUT saves a Markdown file in place of the old one when the version matches, keeping its mode and a symlink", async () => {
    const path = join(home, "notes/edit.md");
    put(path, "one\n");
    chmodSync(path, 0o640);
    const opened = await info("~/notes/edit.md");
    assert.deepEqual([opened.json.editable, opened.json.version], [true, versionOf("one\n")]);
    const saved = await save("~/notes/edit.md", { text: "# Two\n\nжж\n", version: opened.json.version });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.json.ok, saved.json.kind, saved.json.text, saved.json.editable, saved.json.version, saved.json.size], [true, "markdown", "# Two\n\nжж\n", true, versionOf("# Two\n\nжж\n"), 12]);
    assert.equal(readFileSync(path, "utf8"), "# Two\n\nжж\n");
    assert.equal(statSync(path).mode & 0o777, 0o640);
    const stale = await save("~/notes/edit.md", { text: "lost\n", version: opened.json.version });
    assert.deepEqual([stale.status, stale.json.reason, stale.json.error, stale.json.version, stale.json.display], [409, "changed", "The file changed on the server after you opened it.", versionOf("# Two\n\nжж\n"), "~/notes/edit.md"]);
    assert.equal(readFileSync(path, "utf8"), "# Two\n\nжж\n");
    const forced = await save("~/notes/edit.md", { text: "three\n", version: stale.json.version });
    assert.deepEqual([forced.status, readFileSync(path, "utf8")], [200, "three\n"]);
    const target = join(home, "notes/linked-target.md");
    put(target, "target\n");
    symlinkSync(target, join(home, "notes/through-link.md"));
    const linked = await save("~/notes/through-link.md", { text: "via link\n", version: versionOf("target\n") });
    assert.equal(linked.status, 200);
    assert.ok(lstatSync(join(home, "notes/through-link.md")).isSymbolicLink());
    assert.equal(readFileSync(target, "utf8"), "via link\n");
    assert.deepEqual(readdirSync(join(home, "notes")).filter((name) => name.includes(".crew-")), []);
  });

  test("PUT refuses what is not a small Markdown file, a key, a stale or broken body, and what the reader may not open", async () => {
    const readonly = { reason: "readonly", error: "Crew edits only Markdown files of at most 1 MB." };
    const plain = await save("~/notes/plain.txt", { text: "x\n", version: versionOf("первая строка\nsecond\n") });
    assert.deepEqual([plain.status, plain.json.reason, plain.json.error], [400, readonly.reason, readonly.error]);
    put(join(home, "notes/run.sh"), "echo hi\n");
    symlinkSync(join(home, "notes/run.sh"), join(home, "notes/script-link.md"));
    const disguised = await save("~/notes/script-link.md", { text: "rm -rf ~\n", version: versionOf("echo hi\n") });
    assert.deepEqual([disguised.status, disguised.json.reason], [400, "readonly"]);
    assert.equal(readFileSync(join(home, "notes/run.sh"), "utf8"), "echo hi\n");
    put(join(home, "notes/huge.md"), `${"y".repeat(99)}\n`.repeat(11000));
    assert.deepEqual([(await save("~/notes/huge.md", { text: "x", version: "" })).json.reason, (await info("~/notes/huge.md")).json.editable], ["readonly", undefined]);
    put(join(home, "notes/small.md"), "small\n");
    const version = versionOf("small\n");
    const big = await save("~/notes/small.md", { text: "z".repeat(MB + 1), version });
    assert.deepEqual([big.status, big.json.reason, big.json.error], [413, "tooLarge", "Crew saves Markdown files of at most 1 MB."]);
    const key = await save("~/notes/small.md", { text: `${PEM_HEADER}\nb3BlbnNzaC1rZXktdjEAAAAA\n`, version });
    assert.deepEqual([key.status, key.json.reason], [403, "denied"]);
    assert.deepEqual([(await save("~/notes/small.md", { text: "a\0b", version })).json.reason, (await save("~/notes/small.md", "{not json")).json.reason, (await save("~/notes/small.md", { text: 1, version })).json.reason], ["invalid", "invalid", "invalid"]);
    const plainType = await save("~/notes/small.md", { text: "x\n", version }, { "content-type": "text/plain" });
    assert.deepEqual([plainType.status, plainType.json.reason], [400, "invalid"]);
    const foreign: Record<string, string>[] = [{ "content-type": "application/json", "sec-fetch-site": "cross-site" }, { "content-type": "application/json", origin: "https://evil.example" }];
    for (const headers of foreign) {
      const reply = await save("~/notes/small.md", { text: "x\n", version }, headers);
      assert.deepEqual([reply.status, reply.json], [403, { ok: false, reason: "denied", error: "forbidden" }]);
    }
    assert.equal(readFileSync(join(home, "notes/small.md"), "utf8"), "small\n");
    assert.deepEqual([(await save("~/project/.claude/settings.json", { text: "{}", version: "" })).json.reason, (await save("~/notes/missing.md", { text: "x", version: "" })).json.reason, (await save(join(outside, "x.md"), { text: "x", version: "" })).json.reason], ["denied", "missing", "outside"]);
  });

  test("PUT into a folder Crew cannot write is unwritable and leaves nothing behind", { skip: isRoot }, async () => {
    const folder = join(home, "notes/locked-folder");
    put(join(folder, "a.md"), "a\n");
    chmodSync(folder, 0o555);
    try {
      const reply = await save("~/notes/locked-folder/a.md", { text: "b\n", version: versionOf("a\n") });
      assert.deepEqual([reply.status, reply.json.reason, reply.json.error], [403, "unwritable", "Crew can’t write this file."]);
      assert.deepEqual(readdirSync(folder), ["a.md"]);
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  test("saves are events: server-file-saved with the size, server-file-save-refused with reason and path", async () => {
    put(join(home, "notes/logged.md"), "l\n");
    log.length = 0;
    await save("~/notes/logged.md", { text: "logged\n", version: versionOf("l\n") });
    await save("~/notes/logged.md", { text: "again\n", version: versionOf("l\n") });
    await save("~/notes/logged.md", { text: "x" }, { "content-type": "application/json", "sec-fetch-site": "cross-site" });
    assert.deepEqual(log, [
      { kind: "server-file-saved", detail: { size: 7 } },
      { kind: "server-file-save-refused", detail: { reason: "changed", path: join(home, "notes/logged.md") } },
      { kind: "server-file-save-refused", detail: { reason: "forbidden", path: "~/notes/logged.md" } },
    ]);
  });

  test("expandPath takes ~, ~/ and absolute paths only and normalizes them", () => {
    assert.equal(expandPath(policy, "~"), home);
    assert.equal(expandPath(policy, "~/"), home);
    assert.equal(expandPath(policy, "~/a/./b/../c/"), join(home, "a/c"));
    assert.equal(expandPath(policy, "/x//y/../z"), "/x/z");
    assert.equal(expandPath(policy, "/.."), "/");
    for (const bad of [null, "", "~user/x", "~x", "a/b", "./a", "../a", "/a\0", `/${"a".repeat(4096)}`]) assert.equal(expandPath(policy, bad), null);
    assert.equal(expandPath(policy, `/${"a".repeat(4095)}`), `/${"a".repeat(4095)}`);
  });
});

describe("server folders", () => {
  let root: string;
  let home: string;
  let temp: string;
  let projects: string;
  let crew: string;
  let policy: FilePolicy;
  let server: Server;
  let port: number;
  const log: { kind: string; detail: unknown }[] = [];
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const folder = async (path: string, headers: Record<string, string> = {}, at = port) => {
    const reply = await call(at, `/api/fs${query(path)}&folder=1`, { headers });
    return { status: reply.status, json: JSON.parse(reply.body.toString("utf8")) };
  };
  const names = (json: { entries: { name: string }[] }) => json.entries.map((entry) => entry.name);
  const workspace = async (headers: Record<string, string> = {}, at = port, method = "GET") => {
    const reply = await call(at, "/api/fs/workspace", { headers, method });
    return { status: reply.status, json: reply.body.length ? JSON.parse(reply.body.toString("utf8")) : null };
  };

  before(async () => {
    root = realpathSync(tempDir("crew-folders-"));
    home = join(root, "home");
    temp = join(root, "tmp");
    projects = join(home, "projects");
    crew = join(projects, "crew");
    for (const name of ["MAC.md", "file10.md", "file2.md", "B.md", "a.md"]) put(join(crew, "docs", name), `# ${name}\n`);
    for (const name of ["research", "Zeta", "alpha"]) mkdirSync(join(crew, "docs", name), { recursive: true });
    put(join(crew, "README.md"), "# Crew\n");
    put(join(crew, ".git/config"), "[core]\n");
    put(join(crew, ".env"), "TOKEN=1\n");
    put(join(crew, "keys/a.txt"), "k\n");
    put(join(crew, "id_rsa"), "secret\n");
    put(join(crew, "tokenizer/vocab.ts"), "export {};\n");
    put(join(crew, ".claude/CLAUDE.md"), "# Rules\n");
    put(join(crew, ".claude/settings.json"), "{}\n");
    put(join(crew, ".claude/skills/x/SKILL.md"), "# Skill\n");
    for (const name of ["1-desktop.png", "2-mobile.png", "1.html", "samples.json", "notes.md", "bot-token.txt", ".env"]) put(join(crew, ".claude/work/samples", name), "x\n");
    put(join(crew, ".claude/work/secrets/x.png"), "x\n");
    put(join(home, ".claude/skills/x/SKILL.md"), "# Skill\n");
    put(join(home, ".claude/skills/x/shot.png"), "x\n");
    symlinkSync(join(home, ".claude"), join(crew, ".claude/work/home"));
    put(join(home, ".ssh/config"), "Host x\n");
    put(join(home, "elsewhere/x.txt"), "x\n");
    put(join(root, "outside/y.txt"), "y\n");
    put(join(temp, "report.md"), "# Report\n");
    for (let index = 1; index <= 1005; index += 1) put(join(projects, "big", `item-${index}.txt`), "");
    symlinkSync(join(crew, "docs"), join(crew, "latest"));
    symlinkSync(join(crew, "docs/MAC.md"), join(crew, "mac-link.md"));
    symlinkSync(join(home, "elsewhere"), join(crew, "elsewhere-link"));
    symlinkSync(join(home, "elsewhere/x.txt"), join(crew, "elsewhere.txt"));
    symlinkSync(join(crew, "nothing"), join(crew, "broken"));
    execFileSync("mkfifo", [join(crew, "pipe")]);
    policy = filePolicy({
      home,
      roots: [home, temp],
      openFolders: [crew],
      projectFolders: [crew],
      places: [
        { name: "Crew", path: crew, place: "project", agentId: "crew" },
        { name: "Projects", path: `${projects}/`, place: "projects" },
        { name: "Temp", path: temp, place: "temp" },
        { name: "Again", path: crew, place: "folder" },
        { name: "Gone", path: join(home, "gone"), place: "folder" },
        { name: "File", path: join(crew, "README.md"), place: "folder" },
        { name: "SSH", path: join(home, ".ssh"), place: "folder" },
        { name: "Keys", path: join(crew, "keys"), place: "folder" },
        { name: "Outside", path: join(root, "outside"), place: "folder" },
      ],
    });
    ({ server, port } = await serve(policy, log));
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  test("the workspace lists the places in the folder shape; missing, file, denied, repeated and outside places are dropped", async () => {
    const reply = await workspace();
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json, {
      ok: true,
      kind: "workspace",
      path: "",
      display: "Workspace",
      name: "Workspace",
      parent: null,
      crumbs: [],
      entries: [
        { name: "Crew", path: crew, display: "~/projects/crew", kind: "folder", place: "project", agentId: "crew" },
        { name: "Projects", path: projects, display: "~/projects", kind: "folder", place: "projects" },
        { name: "Temp", path: temp, display: temp, kind: "folder", place: "temp" },
      ],
      total: 3,
      hidden: 0,
      truncated: false,
    });
    assert.equal(policy.workspaceText, `~/projects and ${temp}`);
  });

  test("a folder lists one level: folders first, then names in natural order ignoring case; files with their size", async () => {
    const reply = await folder("~/projects/crew/docs");
    assert.equal(reply.status, 200);
    const docs = join(crew, "docs");
    assert.deepEqual({ ...reply.json, entries: [] }, {
      ok: true,
      kind: "folder",
      path: docs,
      display: "~/projects/crew/docs",
      name: "docs",
      parent: crew,
      crumbs: [
        { name: "Projects", path: projects },
        { name: "Crew", path: crew },
        { name: "docs", path: docs },
      ],
      entries: [],
      total: 8,
      hidden: 0,
      truncated: false,
    });
    assert.deepEqual(names(reply.json), ["alpha", "research", "Zeta", "a.md", "B.md", "file2.md", "file10.md", "MAC.md"]);
    const [research, mac] = [reply.json.entries[1], reply.json.entries[7]];
    assert.deepEqual({ ...research, modifiedAt: "" }, { name: "research", path: join(docs, "research"), kind: "folder", modifiedAt: "" });
    assert.deepEqual({ ...mac, modifiedAt: "" }, { name: "MAC.md", path: join(docs, "MAC.md"), kind: "file", size: 9, modifiedAt: "" });
    assert.match(mac.modifiedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  test("parent is null at the outermost place and set below it; crumbs start at the outermost place and name the places", async () => {
    const top = await folder("~/projects/");
    assert.deepEqual([top.json.path, top.json.name, top.json.parent, top.json.crumbs], [projects, "projects", null, [{ name: "Projects", path: projects }]]);
    const nested = await folder(crew);
    assert.deepEqual([nested.json.name, nested.json.parent, nested.json.crumbs], ["crew", projects, [{ name: "Projects", path: projects }, { name: "Crew", path: crew }]]);
    const tmp = await folder(temp);
    assert.deepEqual([tmp.json.name, tmp.json.parent, tmp.json.crumbs, names(tmp.json)], ["tmp", null, [{ name: "Temp", path: temp }], ["report.md"]]);
  });

  test("keys, hidden files, links that lead out or nowhere and FIFOs are counted as hidden, not shown; a symlink takes its target's kind", { timeout: 5000 }, async () => {
    const reply = await folder("~/projects/crew");
    assert.deepEqual(names(reply.json), [".claude", "docs", "latest", "tokenizer", "elsewhere.txt", "mac-link.md", "README.md"]);
    assert.deepEqual([reply.json.total, reply.json.hidden], [7, 7]);
    const latest = reply.json.entries.find((entry: { name: string }) => entry.name === "latest");
    assert.deepEqual({ ...latest, modifiedAt: "" }, { name: "latest", path: join(crew, "latest"), kind: "folder", link: true, modifiedAt: "" });
    const link = reply.json.entries.find((entry: { name: string }) => entry.name === "mac-link.md");
    assert.deepEqual({ ...link, modifiedAt: "" }, { name: "mac-link.md", path: join(crew, "mac-link.md"), kind: "file", link: true, size: 9, modifiedAt: "" });
    const through = await folder("~/projects/crew/latest");
    assert.deepEqual([through.json.path, through.json.parent, through.json.crumbs.at(-1), through.json.entries[0].path], [join(crew, "latest"), crew, { name: "latest", path: join(crew, "latest") }, join(crew, "latest/alpha")]);
  });

  test("a project's .claude lists its folders and Markdown files, and in a folder of it every file but the secrets; a folder whose name only looks like a secret lists", async () => {
    const claude = await folder("~/projects/crew/.claude");
    assert.deepEqual([names(claude.json), claude.json.hidden], [["skills", "work", "CLAUDE.md"], 1]);
    const work = await folder("~/projects/crew/.claude/work");
    assert.deepEqual([names(work.json), work.json.hidden], [["samples"], 2]);
    const samples = await folder("~/projects/crew/.claude/work/samples");
    assert.deepEqual([names(samples.json), samples.json.hidden], [["1-desktop.png", "1.html", "2-mobile.png", "notes.md", "samples.json"], 2]);
    const tokenizer = await folder("~/projects/crew/tokenizer");
    assert.deepEqual([tokenizer.status, names(tokenizer.json)], [200, ["vocab.ts"]]);
  });

  test("the folder check: secret file names do not apply to folders, .claude and .codex open as folders, the rest as for files", () => {
    const table: [string, string | null][] = [
      ["tokenizer", null],
      ["SecretCards", null],
      ["api_token_prod", null],
      [".claude", null],
      [".claude/skills/x", null],
      [".codex", null],
      ["keys", "denied"],
      ["Secrets", "denied"],
      ["credentials/x", "denied"],
      [".claude/.hidden", "denied"],
      [".git", "denied"],
      [".env", "denied"],
      [".vscode", "denied"],
    ];
    assert.deepEqual(
      table.map(([path]) => [path, checkPath(policy, join(crew, path), { folder: true })]),
      table,
    );
    assert.deepEqual(["tokenizer", "SecretCards", ".claude", ".codex"].map((path) => checkPath(policy, join(crew, path))), ["denied", "denied", "denied", "denied"]);
    assert.deepEqual([checkPath(policy, join(root, "outside"), { folder: true }), checkPath(filePolicy({ home, roots: ["/"] }), "/proc/self", { folder: true })], ["outside", "denied"]);
  });

  test("a folder outside the workspace, through a link that leads out, denied, missing or unreadable is refused with its sentence", async () => {
    const outsideWorkspace = { ok: false, reason: "outside", error: `Crew shows folders only inside ~/projects and ${temp}.` };
    assert.deepEqual(await folder("~/elsewhere"), { status: 403, json: { ...outsideWorkspace, path: join(home, "elsewhere"), display: "~/elsewhere" } });
    assert.deepEqual(await folder("~"), { status: 403, json: { ...outsideWorkspace, path: home, display: "~" } });
    assert.deepEqual(await folder("~/projects/crew/elsewhere-link"), { status: 403, json: { ...outsideWorkspace, path: join(crew, "elsewhere-link"), display: "~/projects/crew/elsewhere-link" } });
    const roots = await folder(join(root, "outside"));
    assert.deepEqual([roots.status, roots.json.reason, roots.json.error], [403, "outside", `Crew opens files only inside ~ and ${temp}.`]);
    const denied = "Crew doesn’t open this file: it may hold a key, a token or a password.";
    for (const path of ["~/projects/crew/keys", "~/projects/crew/.git", "~/.ssh"]) {
      const reply = await folder(path);
      assert.deepEqual([path, reply.status, reply.json.reason, reply.json.error], [path, 403, "denied", denied]);
    }
    assert.deepEqual(await folder("~/projects/crew/nothing"), { status: 404, json: { ok: false, reason: "missing", error: "There is no such file on the server.", path: join(crew, "nothing"), display: "~/projects/crew/nothing" } });
    if (!isRoot) {
      put(join(projects, "locked/a.txt"), "a\n");
      chmodSync(join(projects, "locked"), 0o000);
      try {
        assert.deepEqual(await folder("~/projects/locked"), { status: 403, json: { ok: false, reason: "unreadable", error: "Crew can’t read this folder.", path: join(projects, "locked"), display: "~/projects/locked" } });
      } finally {
        chmodSync(join(projects, "locked"), 0o755);
      }
    }
  });

  test("with folder=1 a file answers as it always did; without it a folder is still the folder refusal; raw ignores it", async () => {
    const plain = await call(port, `/api/fs${query("~/projects/crew/README.md")}`);
    const asked = await call(port, `/api/fs${query("~/projects/crew/README.md")}&folder=1`);
    assert.deepEqual([asked.status, JSON.parse(asked.body.toString())], [200, JSON.parse(plain.body.toString())]);
    for (const path of ["~/projects/crew/id_rsa", "~/projects/crew/token", "~/projects/crew/.env", "~/projects/crew/pipe"]) {
      const before = await call(port, `/api/fs${query(path)}`);
      const after = await call(port, `/api/fs${query(path)}&folder=1`);
      assert.deepEqual([path, after.status, JSON.parse(after.body.toString())], [path, before.status, JSON.parse(before.body.toString())]);
    }
    const old = await call(port, `/api/fs${query("~/projects/crew/docs")}`);
    assert.deepEqual([old.status, JSON.parse(old.body.toString())], [400, { ok: false, reason: "folder", error: "This is a folder, not a file.", path: join(crew, "docs"), display: "~/projects/crew/docs" }]);
    const rawFolder = await call(port, `/api/fs/raw${query("~/projects/crew/docs")}&folder=1`);
    assert.deepEqual([rawFolder.status, JSON.parse(rawFolder.body.toString()).reason], [400, "folder"]);
  });

  test("a folder of more than 1000 entries answers the first 1000 in order with the total and truncated", async () => {
    const reply = await folder("~/projects/big");
    assert.deepEqual([reply.json.entries.length, reply.json.total, reply.json.truncated, reply.json.hidden], [1000, 1005, true, 0]);
    assert.deepEqual([reply.json.entries[0].name, reply.json.entries[1].name, reply.json.entries.at(-1).name], ["item-1.txt", "item-2.txt", "item-1000.txt"]);
  });

  test("the workspace has the same Origin checks and methods as files; with no places folders are off", async () => {
    const refused: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }];
    for (const headers of refused) {
      assert.deepEqual(await workspace(headers), { status: 403, json: { ok: false, reason: "denied", error: "forbidden" } });
    }
    assert.equal((await workspace({ origin: "https://crew.example.ts.net:8443" })).status, 200);
    for (const method of ["POST", "HEAD", "PUT"]) assert.equal((await workspace({}, port, method)).status, 405);
    const cross = await folder("~/projects/crew", { "sec-fetch-site": "cross-site" });
    assert.deepEqual(cross, { status: 403, json: { ok: false, reason: "denied", error: "forbidden" } });
    const off = { ok: false, reason: "off", error: "Crew shows no folders on this server." };
    const none = await serve(filePolicy({ home, roots: [home] }));
    const nothing = await serve(null);
    try {
      assert.deepEqual(await workspace({}, none.port), { status: 403, json: off });
      assert.deepEqual(await folder("~/projects", {}, none.port), { status: 403, json: { ...off, path: projects, display: "~/projects" } });
      assert.equal((await call(none.port, `/api/fs${query("~/projects/crew/README.md")}&folder=1`)).status, 200);
      assert.deepEqual(await workspace({}, nothing.port), { status: 403, json: off });
      assert.deepEqual(await folder("~/projects", {}, nothing.port), { status: 403, json: { ok: false, reason: "off", error: "Opening server files is turned off on this server." } });
    } finally {
      await new Promise<void>((resolve) => none.server.close(() => resolve()));
      await new Promise<void>((resolve) => nothing.server.close(() => resolve()));
    }
  });

  test("a listing is a server-folder event with the entries and hidden counts; a refused folder is server-file-refused", async () => {
    log.length = 0;
    await folder("~/projects/crew/docs");
    await workspace();
    await folder("~/projects/crew/keys");
    await folder("~/elsewhere");
    await workspace({ "sec-fetch-site": "cross-site" });
    assert.deepEqual(log, [
      { kind: "server-folder", detail: { entries: 8, hidden: 0 } },
      { kind: "server-folder", detail: { entries: 3, hidden: 0 } },
      { kind: "server-file-refused", detail: { reason: "denied", path: join(crew, "keys") } },
      { kind: "server-file-refused", detail: { reason: "outside", path: join(home, "elsewhere") } },
      { kind: "server-file-refused", detail: { reason: "forbidden", path: null } },
    ]);
  });
});

describe("server files configuration", () => {
  test("CREW_FILE_ROOTS: unset is the default, set replaces it, empty or off turns opening off", () => {
    assert.equal(loadConfig({}).fileRoots, null);
    assert.deepEqual(loadConfig({ CREW_FILE_ROOTS: "" }).fileRoots, []);
    assert.deepEqual(loadConfig({ CREW_FILE_ROOTS: " Off " }).fileRoots, []);
    assert.deepEqual(loadConfig({ CREW_FILE_ROOTS: " , " }).fileRoots, []);
    assert.deepEqual(loadConfig({ CREW_FILE_ROOTS: " ~/work/ , /srv//data/x/,, ~ " }).fileRoots, [join(homedir(), "work"), "/srv/data/x", homedir()]);
    assert.deepEqual(fileRoots("/a,/b"), ["/a", "/b"]);
  });

  test("the policy from the config: default roots, open folders, T3's home closed and Crew's secret files", () => {
    const dir = realpathSync(tempDir("crew-fs-config-"));
    try {
      const cfg = loadConfig({
        CREW_HOME: join(dir, "crew"),
        CREW_CONFIG_DIR: join(dir, ".config/crew"),
        T3_HOME: join(dir, "t3"),
        CREW_ELEVENLABS_KEY_FILE: join(dir, "voice/eleven.txt"),
        CREW_SPEECHIFY_KEY_FILE: join(dir, "voice/speechify.txt"),
        CREW_PEER_KEY_FILE: join(dir, "peers/shared.txt"),
        CREW_APNS_KEY_FILE: join(dir, "push/apns.txt"),
        CLAUDE_CONFIG_DIR: join(dir, "code/account/.claude"),
        CREW_PROJECTS_DIR: join(dir, "code"),
      });
      const agents: AgentConfig[] = [{ id: "talk", name: "Talk", projectRoot: join(dir, "t3/projects/talk"), identity: "talk.md", worktrees: true }];
      const policy = policyFromConfig(cfg, agents)!;
      assert.ok(policy.secretFiles.includes(join(dir, "code/account/.claude/.credentials.json")), "Claude's sign-in file is a secret file");
      for (const folder of [homedir(), tmpdir(), join(dir, "crew"), join(dir, "t3/projects/talk")]) assert.ok(policy.roots.includes(folder), folder);
      const check = (path: string) => checkPath(policy, join(dir, path));
      assert.equal(check("voice/speechify.txt"), "denied");
      assert.equal(check("peers/shared.txt"), "denied");
      assert.deepEqual(
        [
          ".config/crew/agents.json",
          ".config/crew/crew.env",
          ".config/crew/keys/apns.p8",
          "t3/projects/talk/src/app.ts",
          "t3/projects/talk/.env",
          "t3/worktrees/w/a.md",
          "t3/userdata/attachments/a.png",
          "t3/userdata/statev2.sqlite",
          "t3/logs/server.log",
          "voice/eleven.txt",
          "push/apns.txt",
          "crew/cli-token",
          "crew/agents/talk/memory/index.md",
          "t3/projects/talk/.claude/work/a.png",
          "t3/worktrees/w/b/.claude/work/a.png",
          "code/app/.claude/work/a.png",
          "code/account/.claude/work/a.png",
          "crew/agents/talk/.claude/work/a.png",
        ].map(check),
        [null, "denied", "denied", null, "denied", null, null, "denied", "denied", "denied", "denied", "denied", null, null, null, null, "denied", "denied"],
      );
      assert.equal(policyFromConfig(loadConfig({ CREW_FILE_ROOTS: "off" }), agents), null);
      const only = policyFromConfig(loadConfig({ CREW_FILE_ROOTS: join(dir, "crew") }), agents)!;
      assert.deepEqual(only.roots, [join(dir, "crew")]);
      assert.equal(only.rootsText, join(dir, "crew"));
      assert.equal(checkPath(only, join(dir, "t3/projects/talk/a.md")), "outside");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CREW_WORKSPACE: unset is the default places, set replaces them, empty or off turns folders off", () => {
    assert.equal(loadConfig({}).workspace, null);
    assert.deepEqual(loadConfig({ CREW_WORKSPACE: "" }).workspace, []);
    assert.deepEqual(loadConfig({ CREW_WORKSPACE: " Off " }).workspace, []);
    assert.deepEqual(loadConfig({ CREW_WORKSPACE: " ~/work/ , /srv//data/x/,, ~ " }).workspace, [join(homedir(), "work"), "/srv/data/x", homedir()]);
  });

  test("the workspace from the config: each agent's project, Projects, Worktrees, Agent memory and Temp; missing ones and those outside the roots dropped", () => {
    const dir = realpathSync(tempDir("crew-fs-places-"));
    try {
      for (const folder of ["projects/talk", "t3/worktrees", "crew/agents", "data"]) mkdirSync(join(dir, folder), { recursive: true });
      const env = { CREW_HOME: join(dir, "crew"), CREW_CONFIG_DIR: join(dir, ".config/crew"), T3_HOME: join(dir, "t3"), CREW_PROJECTS_DIR: join(dir, "projects") };
      const agents: AgentConfig[] = [
        { id: "talk", name: "Talk", projectRoot: join(dir, "projects/talk"), identity: "talk.md", worktrees: true },
        { id: "gone", name: "Gone", projectRoot: join(dir, "projects/gone"), identity: "gone.md", worktrees: true },
      ];
      const places = (extra: Record<string, string> = {}) => policyFromConfig(loadConfig({ ...env, ...extra }), agents)!.places.map((place) => [place.name, place.path, place.place, place.agentId ?? null]);
      assert.deepEqual(places(), [
        ["Talk", join(dir, "projects/talk"), "project", "talk"],
        ["Projects", join(dir, "projects"), "projects", null],
        ["Worktrees", join(dir, "t3/worktrees"), "worktrees", null],
        ["Agent memory", join(dir, "crew/agents"), "memory", null],
        ["Temp", resolve(tmpdir()), "temp", null],
      ]);
      assert.deepEqual(places({ CREW_WORKSPACE: `${join(dir, "data")}, ${join(dir, "projects")}/, ${join(dir, "projects/talk")}, ${join(dir, "missing")}` }), [
        ["data", join(dir, "data"), "folder", null],
        ["Projects", join(dir, "projects"), "projects", null],
        ["Talk", join(dir, "projects/talk"), "project", "talk"],
      ]);
      assert.deepEqual(places({ CREW_WORKSPACE: "off" }), []);
      assert.deepEqual(places({ CREW_FILE_ROOTS: join(dir, "crew") }), [["Agent memory", join(dir, "crew/agents"), "memory", null]]);
      rmSync(join(dir, "t3/worktrees"), { recursive: true });
      assert.deepEqual(places().map(([name]) => name), ["Talk", "Projects", "Agent memory", "Temp"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a path under the home folder is shown with ~", () => {
    assert.deepEqual([homeDisplay(homedir()), homeDisplay(join(homedir(), "projects/crew")), homeDisplay("/srv/x")], ["~", "~/projects/crew", "/srv/x"]);
  });

  test("roots in the sentence: nested ones dropped, the home folder as ~", () => {
    const home = join(tmpdir(), "nobody-home");
    assert.equal(filePolicy({ home, roots: [home, "/srv/a", join(home, "projects/x"), "/srv/a/b"] }).rootsText, "~ and /srv/a");
    assert.equal(filePolicy({ home, roots: ["/srv/a", "/srv/b", join(home, "x")] }).rootsText, "/srv/a, /srv/b and ~/x");
    assert.equal(filePolicy({ home, roots: [join(home, "x")] }).rootsText, "~/x");
  });
});

describe("server files in the app", () => {
  let app: TestApp;
  after(async () => {
    await app?.cleanup();
  });

  test("/api/fs and /api/fs/raw are routed before the API's 404, with the policy built from the config", async () => {
    app = makeApp();
    const plan = join(app.fx.dir, "projects/alpha/docs/plan.md");
    mkdirSync(dirname(plan), { recursive: true });
    writeFileSync(plan, "# Plan\n");
    const port = await app.listen();
    const reply = await call(port, `/api/fs${query(plan)}`);
    assert.equal(reply.status, 200);
    assert.deepEqual([JSON.parse(reply.body.toString()).kind, JSON.parse(reply.body.toString()).text], ["markdown", "# Plan\n"]);
    const bytes = await call(port, `/api/fs/raw${query(plan)}`, { method: "HEAD" });
    assert.deepEqual([bytes.status, bytes.headers["content-length"]], [200, "7"]);
    assert.equal(JSON.parse((await call(port, `/api/fs${query(join(app.fx.home, "cli-token"))}`)).body.toString()).reason, "denied");
    assert.equal((await call(port, "/api/fs/other")).status, 404);
    assert.deepEqual(
      app.store.events("server-file").map((event) => event.detail),
      [
        { kind: "markdown", size: 7, raw: true },
        { kind: "markdown", size: 7, raw: false },
      ],
    );
    assert.equal(app.store.events("server-file-refused").length, 1);
    await app.cleanup();
    app = makeApp({ env: { CREW_FILE_ROOTS: "off" } });
    assert.equal(app.serverFiles, null);
    const offPort = await app.listen();
    assert.equal(JSON.parse((await call(offPort, `/api/fs${query(plan)}`)).body.toString()).reason, "off");
  });

  test("/api/fs/workspace and folders are routed too, with the agents' projects as places", async () => {
    await app?.cleanup();
    const fx = fixture();
    const docs = join(fx.dir, "projects/alpha/docs");
    mkdirSync(docs, { recursive: true });
    writeFileSync(join(docs, "plan.md"), "# Plan\n");
    app = makeApp({ fx });
    const port = await app.listen();
    const places = JSON.parse((await call(port, "/api/fs/workspace")).body.toString());
    assert.deepEqual(places.entries.find((entry: { agentId?: string }) => entry.agentId === "alpha"), { name: "Alpha", path: join(app.fx.dir, "projects/alpha"), display: join(app.fx.dir, "projects/alpha"), kind: "folder", place: "project", agentId: "alpha" });
    const listed = JSON.parse((await call(port, `/api/fs${query(docs)}&folder=1`)).body.toString());
    assert.deepEqual([listed.kind, listed.entries.map((entry: { name: string }) => entry.name)], ["folder", ["plan.md"]]);
    assert.equal(app.store.events("server-folder").length, 2);
    await app.cleanup();
    app = makeApp({ env: { CREW_WORKSPACE: "off" } });
    const offPort = await app.listen();
    assert.equal(JSON.parse((await call(offPort, "/api/fs/workspace")).body.toString()).reason, "off");
  });
});
