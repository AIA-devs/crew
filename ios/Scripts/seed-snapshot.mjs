import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import WebSocket from "ws";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const base = option("--url", process.env.CREW_URL || `http://127.0.0.1:${process.env.CREW_PORT || 4831}`).replace(/\/+$/, "");
const home = option("--home", process.env.CREW_HOME || "");
const out = option("--out", "");
const missedCall = !args.includes("--no-missed-call");
const history = Math.max(0, Number(option("--history", "0")) || 0);
const historyAgents = option("--history-agents", "").split(",").map((id) => id.trim()).filter(Boolean);
const busy = Math.max(0, Number(option("--busy", "0")) || 0);
const flood = Math.max(0, Number(option("--flood", "0")) || 0);
const newAgents = args.includes("--new-agents");
const flockOnly = args.includes("--flock");
const oldChat = args.includes("--search");
const projectsDir = option("--projects", process.env.CREW_PROJECTS_DIR || "");
const socketUrl = `${base.replace(/^http/, "ws")}/ws`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const videoFixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures", "video");
const videoFixture = (name) => {
  const path = join(videoFixtures, name);
  return existsSync(path) ? readFileSync(path) : null;
};

async function request(url, init) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, init);
    } catch (error) {
      if (attempt >= 3 || error?.cause?.code !== "ECONNRESET") throw error;
      await sleep(200);
    }
  }
}
const log = (line) => console.error(`[seed] ${line}`);

async function waitHealthy() {
  for (let i = 0; i < 150; i++) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error(`no Crew server at ${base}`);
}

async function dev(command, body = {}) {
  const res = await request(`${base}/api/dev/${command}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!json.ok) throw new Error(`${command}: ${json.error}`);
  return json;
}

async function cli(command, threadId, body) {
  const tokenFile = home ? join(home, "cli-token") : "";
  if (!tokenFile || !existsSync(tokenFile)) return null;
  const token = readFileSync(tokenFile, "utf8").trim();
  const res = await request(`${base}/api/cli/${command}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-crew-thread": threadId }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!json.ok) throw new Error(`cli ${command}: ${json.error}`);
  return json;
}

class Socket {
  constructor(url) {
    this.frames = [];
    this.waiters = [];
    this.closed = null;
    this.ws = new WebSocket(url);
    this.ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const frame = JSON.parse(data.toString());
      if (frame.t === "ping") {
        this.ws.send(JSON.stringify({ t: "pong" }));
        return;
      }
      this.frames.push(frame);
      for (const waiter of this.waiters.slice()) {
        if (waiter.pred(frame)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.ok(frame);
        }
      }
    });
    this.ws.on("close", (code) => {
      this.closed = code;
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.fail(this.closedError(waiter.label));
      }
    });
  }
  closedError(label) {
    return new Error(`the server closed the socket (${this.closed}) before ${label}`);
  }
  opened() {
    return new Promise((ok, fail) => {
      this.ws.once("open", ok);
      this.ws.once("error", fail);
    });
  }
  waitFor(pred, label, ms = 60000) {
    const seen = this.frames.find(pred);
    if (seen) return Promise.resolve(seen);
    if (this.closed !== null) return Promise.reject(this.closedError(label));
    return new Promise((ok, fail) => {
      const waiter = { pred, label, ok, fail };
      this.waiters.push(waiter);
      waiter.timer = setTimeout(() => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) {
          this.waiters.splice(at, 1);
          fail(new Error(`timeout waiting for ${label}`));
        }
      }, ms);
    });
  }
  send(frame, bytes) {
    this.ws.send(JSON.stringify(frame));
    if (bytes) this.ws.send(bytes);
  }
}

let socket;
let counter = 0;
const clientId = () => `seed-${Date.now()}-${++counter}`;

async function agentsNow() {
  const res = await request(`${base}/api/dev/state`);
  const json = await res.json();
  if (!json.ok) throw new Error(`state: ${json.error}`);
  return json.agents;
}

async function threadOf(agentId) {
  for (let i = 0; i < 100; i++) {
    const agent = (await agentsNow()).find((item) => item.id === agentId);
    if (agent?.threadId) return agent.threadId;
    await sleep(200);
  }
  throw new Error(`${agentId} has no thread`);
}

async function andreiText(agentId, text) {
  const id = clientId();
  socket.send({ t: "send", agentId, text, clientId: id });
  await socket.waitFor((f) => f.t === "message" && f.message.body?.clientId === id, `${agentId} text`);
}

async function andreiVoice(agentId, text) {
  const id = clientId();
  socket.send({ t: "voice.message", agentId, mime: "audio/wav", clientId: id }, Buffer.from(`FAKE:${text}`, "utf8"));
  await socket.waitFor((f) => f.t === "message" && f.message.body?.clientId === id, `${agentId} voice`);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function png(width, height, paint) {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(paint(x / width, y / height), y * row + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const phoneShot = () =>
  png(390, 844, (x, y) => {
    if (x > 0.08 && x < 0.92 && y > 0.46 && y < 0.62) return [236, 236, 252];
    return [Math.round(60 + 80 * y), Math.round(40 + 40 * x), Math.round(140 + 90 * (1 - y))];
  });

const chart = () =>
  png(600, 400, (x, y) => {
    const line = 0.75 - 0.5 * x + 0.08 * Math.sin(x * 18);
    if (Math.abs(y - line) < 0.012) return [229, 72, 77];
    return y > 0.9 ? [220, 220, 216] : [250, 250, 248];
  });

const desktopShot = () =>
  png(1400, 900, (x, y) => {
    if (y < 0.04) return [236, 236, 238];
    if (x < 0.22) return [246, 246, 247];
    if (x > 0.3 && x < 0.9 && y > 0.12 + 0.1 * Math.floor((y - 0.12) / 0.1) && y < 0.18 + 0.1 * Math.floor((y - 0.12) / 0.1)) return [222, 232, 252];
    return [255, 255, 255];
  });

function lzw(minCode, pixels) {
  const clear = 1 << minCode;
  const end = clear + 1;
  let size = minCode + 1;
  let next = end + 1;
  let table = new Map();
  const out = [];
  let acc = 0;
  let bits = 0;
  const emit = (code) => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      out.push(acc & 0xff);
      acc >>>= 8;
      bits -= 8;
    }
  };
  emit(clear);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const pixel = pixels[i];
    const key = prefix * 256 + pixel;
    const known = table.get(key);
    if (known !== undefined) {
      prefix = known;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      table = new Map();
      size = minCode + 1;
      next = end + 1;
    } else {
      if (next >= 1 << size) size++;
      table.set(key, next++);
    }
    prefix = pixel;
  }
  emit(prefix);
  emit(end);
  if (bits > 0) out.push(acc & 0xff);
  return Buffer.from(out);
}

function gif(width, height, palette, frames) {
  const u16 = (value) => Buffer.from([value & 0xff, (value >> 8) & 0xff]);
  const colors = Buffer.alloc(4 * 3);
  palette.slice(0, 4).forEach((color, index) => colors.set(color, index * 3));
  const parts = [Buffer.from("GIF89a", "ascii"), u16(width), u16(height), Buffer.from([0x91, 0, 0]), colors];
  parts.push(Buffer.from([0x21, 0xff, 0x0b]), Buffer.from("NETSCAPE2.0", "ascii"), Buffer.from([3, 1, 0, 0, 0]));
  for (const { delay, paint } of frames) {
    parts.push(Buffer.from([0x21, 0xf9, 4, 0]), u16(delay), Buffer.from([0, 0]));
    parts.push(Buffer.from([0x2c]), u16(0), u16(0), u16(width), u16(height), Buffer.from([0]));
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = paint(x / width, y / height);
    const data = lzw(2, pixels);
    parts.push(Buffer.from([2]));
    for (let at = 0; at < data.length; at += 255) {
      const block = data.subarray(at, at + 255);
      parts.push(Buffer.from([block.length]), block);
    }
    parts.push(Buffer.from([0]));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

const loopGif = () =>
  gif(
    240,
    160,
    [
      [229, 72, 77],
      [62, 99, 221],
      [255, 255, 255],
      [24, 24, 27],
    ],
    [0, 1, 2, 3].map((step) => ({
      delay: 50,
      paint: (x, y) => {
        const dx = x - (0.14 + 0.24 * step);
        const dy = ((y - 0.24) * 2) / 3;
        if (dx * dx + dy * dy < 0.006) return 2;
        if (y > 0.86 && x < 0.25 * (step + 1)) return 3;
        return step % 2;
      },
    })),
  );

async function upload(agentId, name, bytes, type = "image/png") {
  const res = await request(`${base}/api/files?agent=${encodeURIComponent(agentId)}&name=${encodeURIComponent(name)}`, { method: "POST", headers: { "content-type": type }, body: bytes });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!json.ok) throw new Error(`upload ${name}: ${json.error}`);
  return json.file.id;
}

async function andreiPhoto(agentId, text, ...photos) {
  const ids = [];
  for (const [name, bytes, type] of photos) ids.push(await upload(agentId, name, bytes, type));
  const id = clientId();
  socket.send({ t: "send", agentId, text, clientId: id, attachments: ids });
  await socket.waitFor((f) => f.t === "message" && f.message.body?.clientId === id, `${agentId} photo`);
}

async function agentReply(agentId, text) {
  await threadOf(agentId);
  for (let i = 0; ; i++) {
    try {
      await dev("complete", { agentId, text });
      break;
    } catch (error) {
      if (i >= 100 || !/no active run|has no thread/.test(String(error.message))) throw error;
      await sleep(200);
    }
  }
  const head = text.slice(0, 24);
  await socket.waitFor((f) => f.t === "message" && f.message.agentId === agentId && f.message.role === "agent" && String(f.message.body?.text ?? "").startsWith(head), `${agentId} reply`);
}

async function agentSays(agentId, text) {
  const { messageId } = await dev("agent-message", { agentId, text });
  await socket.waitFor((f) => f.t === "message" && f.message.id === messageId, `${agentId} message`);
}

async function question(agentId, input) {
  const { questionId, messageId } = await dev("question", { agentId, ...input });
  await socket.waitFor((f) => f.t === "message" && f.message.id === messageId, `${agentId} question`);
  return questionId;
}

function pdf(pages) {
  const objects = [];
  const add = (body) => objects.push(body);
  const catalog = add("");
  const tree = add("");
  const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const regular = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (const page of pages) {
    const stream = page.join("\n");
    const contents = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${bold} 0 R /F2 ${regular} 0 R >> >> /Contents ${contents} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let body = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

const pdfText = (x, y, size, font, lines) => [`BT 0.09 0.09 0.11 rg /${font} ${size} Tf ${Math.round(size * 1.45)} TL ${x} ${y} Td`, ...lines.map((line) => `(${line.replace(/[\\()]/g, "\\$&")}) Tj T*`), "ET"];

const buildReport = () =>
  pdf([
    [
      ...pdfText(56, 780, 24, "F1", ["Crew build report"]),
      ...pdfText(56, 748, 12, "F2", ["iPhone 0.1.0 (22) and Mac 0.1.0 (21), Xcode Cloud, December 4"]),
      "0.36 0.36 0.84 rg 56 690 483 3 re f",
      ...pdfText(56, 650, 15, "F1", ["Summary"]),
      ...pdfText(56, 622, 12, "F2", [
        "Both builds passed on the first try after the signing profile was renewed.",
        "Unit tests: 431 passed, 0 failed. UI snapshots: 96 taken, all reviewed.",
        "The Mac app opens server files in a pane beside the chat.",
        "Markdown files can be edited and saved back to the server.",
      ]),
      ...pdfText(56, 520, 15, "F1", ["Timings"]),
      "0.85 0.85 0.82 rg 56 330 483 160 re f",
      "0.36 0.36 0.84 rg 76 352 60 120 re f 166 352 60 96 re f 256 352 60 132 re f 346 352 60 72 re f 436 352 60 104 re f",
      ...["Resolve", "Compile", "Link", "Sign", "Upload"].flatMap((label, n) => pdfText(78 + n * 90, 334, 10, "F2", [label])),
    ],
    [
      ...pdfText(56, 780, 18, "F1", ["Page 2: what changed"]),
      ...pdfText(56, 740, 12, "F2", Array.from({ length: 24 }, (_, n) => `${n + 1}. Change ${n + 1}: checked on the iPhone and on the Mac, no regressions found.`)),
    ],
  ]);

const releasePlan = [
  "# План релиза 0.1.0 (22)",
  "",
  "Что входит в сборку и как проверяем перед TestFlight.",
  "",
  "## Что сделано",
  "",
  "- Файлы открываются **сбоку от чата** на Mac",
  "- Markdown можно править: *Preview* и *Edit*",
  "- PDF и текст смотрятся прямо в Crew",
  "",
  "## Проверка",
  "",
  "1. Собрать iPhone и Mac",
  "2. Прогнать `swift test`",
  "3. Отправить в TestFlight",
  "",
  "| Платформа | Сборка | Статус |",
  "|---|---|---|",
  "| iPhone | 0.1.0 (22) | готово |",
  "| Mac | 0.1.0 (21) | проверка |",
  "",
  "```swift",
  "let pane = FilePaneWidth.pane(stored: 0, detail: 1580)",
  "split.show(file, beside: chat, width: pane)",
  "```",
  "",
  "Лог сервера: [server.log](server.log)",
  "",
  "Полный лог: [server-full.log](server-full.log)",
  "",
  "Строка лога: [6000](server-full.log:6000)",
  "",
].join("\n");

const serverLog = Array.from({ length: 90 }, (_, n) => {
  const second = String(n % 60).padStart(2, "0");
  const minute = String(Math.floor(n / 60)).padStart(2, "0");
  const lines = [
    "INFO  crew: socket open (web, 1 client)",
    "INFO  t3: turn started for claude-workers",
    "DEBUG files: GET /api/fs ~/crew-snapshot/release-plan.md 200 1.8 KB",
    "INFO  push: held back, the Mac app is in front",
    "WARN  t3: narration slow (412 ms), retrying once",
    "INFO  files: PUT /api/fs ~/crew-snapshot/release-plan.md 200 saved",
  ];
  return `2026-12-04 14:${minute}:${second}  ${lines[n % lines.length]}`;
}).join("\n") + "\n";

const fullLog = Array.from({ length: 12000 }, (_, n) => {
  const line = `line ${String(n + 1).padStart(5, "0")}`;
  if (n === 2) return `${line}\tcolumn\tafter tabs`;
  if (n === 4) return `${line}  ${"long line, ".repeat(300)}end`;
  return `${line}  INFO  t3: turn ${n % 97} went on for ${(n * 37) % 900} ms, no warnings`;
}).join("\n") + "\n";

function writeSnapshotFiles() {
  const folder = join(homedir(), "crew-snapshot");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "release-plan.md"), releasePlan);
  writeFileSync(join(folder, "build-report.pdf"), buildReport());
  writeFileSync(join(folder, "screen.png"), desktopShot());
  writeFileSync(join(folder, "server.log"), serverLog);
  writeFileSync(join(folder, "server-full.log"), fullLog);
  return "~/crew-snapshot";
}

const tildePath = (path) => {
  const home = homedir();
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
};

const atlasFiles = {
  "README.md": "# Atlas\n\nПриложение для учёта поездок команды: маршруты, бюджеты, отчёты.\n\n- `docs/` планы и исследования\n- `src/` код\n",
  "package.json": `${JSON.stringify({ name: "atlas", version: "0.4.0", private: true, scripts: { dev: "vite --host", test: "node --test" } }, null, 2)}\n`,
  "docs/plan.md": "# План на декабрь\n\n1. Выгрузка отчётов в CSV\n2. Новый экран маршрута\n3. Интервью с пятью командами\n",
  "docs/roadmap.pdf": () => buildReport(),
  "docs/.draft.md": "# Черновик\n",
  "docs/research/interviews.md": "# Interviews, December\n\nПять команд, по 30 минут. Главное: отчёты нужны раз в неделю, а не в месяц.\n\n| Команда | Поездок в месяц | Боль |\n|---|---|---|\n| Продажи | 14 | чеки теряются |\n| Поддержка | 3 | долгие согласования |\n",
  "docs/research/survey.csv": "team,trips,score\nsales,14,3\nsupport,3,4\ndesign,2,5\n",
  "docs/screenshots/home.png": () => phoneShot(),
  "docs/screenshots/route.png": () => chart(),
  "src/app.ts": "export function start() {\n  return \"atlas\";\n}\n",
  "src/server.ts": "import { start } from \"./app.ts\";\n\nconsole.log(start());\n",
  "src/components/Header.tsx": "export function Header() {\n  return <h1>Atlas</h1>;\n}\n",
  "logs/build.log": `${Array.from({ length: 40 }, (_, n) => `2026-12-04 10:${String(n).padStart(2, "0")}:00  INFO  build: step ${n + 1} done`).join("\n")}\n`,
};

function writeAtlas() {
  if (!projectsDir) return null;
  const root = join(projectsDir, "atlas");
  for (const [name, content] of Object.entries(atlasFiles)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "function" ? content() : content);
  }
  return `${tildePath(join(root, "docs"))}/`;
}

const reportCode = [
  "**Успеваем к пятнице.** Что сделано:",
  "",
  "- перенёс `exports` на новый API",
  "- сверил ноябрь: расхождений нет",
  "- осталось два отчёта с НДС",
  "",
  "Новый эндпоинт:",
  "",
  "```ts",
  "export async function exportReport(id: string) {",
  "  const rows = await db.report(id).rows();",
  "  return toCsv(rows, { bom: true, delimiter: \";\" });",
  "}",
  "```",
  "",
  "Подробности в [отчёте](https://example.com/reports/42).",
].join("\n");

const swiftCode = [
  "Адрес сервера теперь проверяется до подключения:",
  "",
  "```swift",
  "let url = ServerAddress.resolve(stored: stored, cachedServer: store?.lastServer())",
  "guard let url else { return showSettings() }",
  "```",
  "",
  "`swift test`: 412 тестов, все зелёные.",
].join("\n");

const macReport = [
  "Собрал Mac-версию: она запускается, подключается к серверу, показывает чаты и звонит. Ночью дважды падала сборка в Xcode Cloud из-за подписи, поправил профиль и перезапустил, теперь обе сборки, iPhone и Mac, проходят с первого раза.",
  "",
  "1. Поставь TestFlight из Mac App Store и войди своим Apple ID.",
  "2. При первом запуске впиши адрес сервера, как на телефоне, и разреши уведомления.",
  "3. Если что-то выглядит не так, пришли скриншот, поправлю в следующей сборке.",
].join("\n");

const historyReplies = [
  (n) => [
    `**Сводка по задаче ${n}.** Что сделано за день:`,
    "",
    "- перенёс выгрузку на новый API и сверил ноябрь, расхождений нет",
    "- починил импорт: две строки задваивались при повторной загрузке",
    "- обновил документацию в `docs/ARCHITECTURE.md`, раздел 13",
    "",
    "Что осталось: два отчёта с НДС и проверка на живых данных. Если сверка за декабрь сойдётся, выкатываю завтра утром, иначе вернусь с вопросом.",
  ].join("\n"),
  (n) => [
    `Сборка ${n}: нашёл, почему падала. Профиль подписи истёк ночью, Xcode Cloud взял старый.`,
    "",
    "```swift",
    "let url = ServerAddress.resolve(stored: stored, cachedServer: store?.lastServer())",
    "guard let url else { return showSettings() }",
    "try await connection.start(url: url, timeout: .seconds(10))",
    "```",
    "",
    "Перезапустил, обе сборки зелёные. `swift test`: 431 тест, все проходят.",
  ].join("\n"),
  (n) => `Готово, ${n}. Проверил на телефоне и на Mac, всё сходится.`,
  (n) => [
    `Сравнение вариантов ${n}:`,
    "",
    "| Вариант | Время | Риск |",
    "|---|---|---|",
    "| Откатить 2.4.1 | 1 час | пользователи теряют новые экраны |",
    "| Хотфикс сегодня | 1 день | ревью App Store |",
    "| Подождать до утра | 0 | ещё ночь с ошибкой у 3% |",
    "",
    "Рекомендую хотфикс: фикс готов и проверен на трёх часах.",
  ].join("\n"),
  (n) => [
    `Письмо ${n} от бухгалтерии: разобрался. Коротко: они просят акт сверки за третий квартал и подтверждение платежей за октябрь, потому что банк вернул два платежа из-за неверного назначения. Я подготовил черновик ответа и приложил выписки, осталось твоё подтверждение.`,
    "",
    "Второе: поставщик хостинга поднимает цены с января на 12%. Посмотрел альтернативы, переезд займёт около двух дней работы и окупится за четыре месяца. Предлагаю обсудить в пятницу, ничего срочного.",
    "",
    "Третье: напоминание про продление домена, срок через три недели, автопродление включено.",
  ].join("\n"),
];

const historyAsks = [
  (n) => `Как там задача ${n}? Успеваем?`,
  (n) => `Посмотри, пожалуйста, почему опять упала сборка, и пришли коротко, что сломалось (${n})`,
  (n) => `Ок ${n}`,
  (n) => `Сравни варианты по релизу ${n}, что быстрее и что безопаснее`,
  (n) => `Что там с почтой ${n}?`,
];

const historyShort = [
  (n) => `Да, ${n} готово.`,
  (n) => `Смотрю ${n}, вернусь через десять минут.`,
  (n) => `Ок, ${n} закрыл и отметил в плане.`,
  (n) => `Проверил ${n}: всё сходится, ничего делать не нужно.`,
];

const historyReport = (n, parts) =>
  [
    `**Отчёт ${n}.** Разобрал всё по порядку, ниже то, что нашёл и что предлагаю.`,
    ...Array.from({ length: parts }, (_, at) => historyReplies[(n + at) % historyReplies.length](`${n}.${at + 1}`)),
  ].join("\n\n");

const historyRuns = [
  { rounds: 13, parts: 0 },
  { rounds: 5, parts: 4 },
  { rounds: 9, parts: 0 },
  { rounds: 8, parts: 1 },
  { rounds: 4, parts: 7 },
  { rounds: 16, parts: 0 },
  { rounds: 6, parts: 2 },
];

async function seedHistory(agentId, count, photoId) {
  let sent = 0;
  for (let n = 1, run = 0, left = historyRuns[0].rounds; sent < count; n++, left--) {
    while (left <= 0) {
      run = (run + 1) % historyRuns.length;
      left = historyRuns[run].rounds;
    }
    const { parts } = historyRuns[run];
    const pick = n % historyAsks.length;
    if (n % 9 === 0) {
      await andreiVoice(agentId, `Голосовое ${n}: проверь, пожалуйста, вечером отчёт и напиши, если что-то не сходится`);
    } else if (photoId && n % 23 === 0) {
      const id = clientId();
      socket.send({ t: "send", agentId, text: `Скриншот ${n}`, clientId: id, attachments: [photoId] });
      await socket.waitFor((f) => f.t === "message" && f.message.body?.clientId === id, `${agentId} history photo`);
    } else {
      await andreiText(agentId, historyAsks[pick](n));
    }
    await agentSays(agentId, parts === 0 ? historyShort[n % historyShort.length](n) : historyReport(n, parts));
    sent += 2;
  }
  await agentReply(agentId, "Всё по списку закрыл, остальное завтра.");
  socket.send({ t: "read", agentId });
}

const pelican = {
  query: "пеликан",
  count: 420,
  found: 8,
};

function oldMessage(n, at) {
  const later = (minutes) => new Date(Date.parse(at) + minutes * 60_000).toISOString();
  const his = (text, via = "text") => ["andrei", "text", { text, via }];
  const agent = (text) => ["agent", "text", { text, via: "text" }];
  if (n === 6) return his("Заведи проект «Пеликан»: сайт, рассылка и смета, детали пришлю позже");
  if (n === 20) {
    return [
      "agent",
      "question",
      {
        questionId: "old-domain",
        task: "Сайт",
        context: "Оба домена свободны.",
        question: "Какой домен берём для Пеликана?",
        options: ["pelikan.studio"],
        recommendation: "Взять pelican.studio на год",
        ifNoAnswer: "",
        urgent: false,
        status: "answered",
        answer: "pelikan.studio, он короче",
        answeredAt: later(4),
      },
    ];
  }
  if (n === 70) {
    const report = historyReport(n, 7).split("\n\n").slice(1).join("\n\n");
    return agent(`**Большой отчёт.** Начну с главного: проект «Пеликан» идёт по плану.\n\n${report}\n\n| Проект | Срок |\n|---|---|\n| Пеликан | пятница |\n| Atlas | через неделю |\n\nИтог: пеликан почти готов к запуску.`);
  }
  if (n === 120) return his("Слушай, я тут посмотрел на всё это ещё раз по дороге домой. Рассылка мне нравится, картинки тоже, а вот тексты надо сделать короче, их никто не дочитает. И ещё, пожалуйста, пересчитай до завтра смету по пеликану, там что-то не сходится", "voice");
  if (n === 170) {
    const lines = ["Привет, есть минута?", "Да, говори", "Подрядчик ответил, готов начать в понедельник", "Отлично, а сколько он хочет?", "Двести тысяч за всё, это по проекту Пеликан", "Нормально, соглашайся", "Хорошо, напишу ему сегодня"];
    return ["andrei", "call", { callId: "old-call", direction: "incoming", status: "ended", reason: null, startedAt: at, endedAt: later(3), transcript: lines.map((text, i) => ({ who: i % 2 === 0 ? "agent" : "andrei", text, at: later(i / 4) })) }];
  }
  if (n === 330) return his("Что там с пеликаном?");
  if (n === 331) return agent("**Пеликан** почти готов: осталась смета и ещё один текст.");
  if (n === 405) return agent("Выложил макет: [пеликан, третья версия](https://example.com/pelican). Собирается командой `npm run пеликан`.");
  if (n % 2 === 0) return n % 18 === 0 ? his(`Голосовое ${n}: проверь, пожалуйста, вечером отчёт`, "voice") : his(historyAsks[n % historyAsks.length](n));
  return agent(n % 21 === 0 ? historyReport(n, 2) : historyShort[n % historyShort.length](n));
}

function seedOldChat(agentId) {
  const db = new DatabaseSync(join(home, "crew.sqlite"));
  db.exec("PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE");
  const add = db.prepare("INSERT INTO messages(agent_id, role, kind, body_json, created_at) VALUES(?, ?, ?, ?, ?)");
  const step = (58 * 24 * 3600_000) / pelican.count;
  const start = Date.now() - 60 * 24 * 3600_000;
  for (let n = 0; n < pelican.count; n++) {
    const at = new Date(start + n * step).toISOString();
    const [role, kind, body] = oldMessage(n, at);
    add.run(agentId, role, kind, JSON.stringify(body), at);
  }
  db.exec("COMMIT");
  db.close();
  socket.send({ t: "read", agentId });
  return { agentId, query: pelican.query, found: pelican.found };
}

async function floodChats(agents, count) {
  const started = Date.now();
  await Promise.all(
    agents.map(async (agent) => {
      for (let n = 1, run = 0, left = historyRuns[0].rounds; n <= count; n++, left--) {
        while (left <= 0) {
          run = (run + 1) % historyRuns.length;
          left = historyRuns[run].rounds;
        }
        const { parts } = historyRuns[run];
        await dev("agent-message", { agentId: agent.id, text: parts === 0 ? historyShort[n % historyShort.length](n) : historyReport(n, parts) });
      }
    }),
  );
  for (const agent of agents) socket.send({ t: "read", agentId: agent.id });
  await sleep(500);
  log(`${count} live messages into each of ${agents.length} chats in ${Math.round((Date.now() - started) / 1000)} s`);
}

const scenarios = [
  async (agentId) => {
    await andreiText(agentId, "Как там миграция отчётов? Успеваем к пятнице?");
    await agentReply(agentId, reportCode);
    await andreiVoice(agentId, "Окей, а что с НДС за ноябрь? Там были странные цифры, проверь пожалуйста");
    await agentReply(agentId, "Проверил: две строки задвоились при импорте 14 ноября. Убрал дубли, сверка сходится до копейки.");
    const id = await question(agentId, {
      task: "Миграция отчётов",
      context: "Новая выгрузка готова, сверка за ноябрь сошлась. Старую выгрузку выключу после выкатки.",
      question: "Выкатывать новую выгрузку сегодня в 19:00?",
      options: ["Подождать сверки за декабрь", "Только для меня"],
      recommendation: "Выкатить сегодня в 19:00",
      ifNoAnswer: "Выкачу завтра в 10:00",
      urgent: false,
    });
    socket.send({ t: "agent.pin", agentId, pinned: true });
    return { question: id };
  },
  async (agentId) => {
    await andreiText(agentId, "Собери версию для Mac и пришли скриншоты");
    await threadOf(agentId);
    await agentSays(agentId, macReport);
    await andreiText(agentId, "Ок, а адрес сервера он проверяет?");
    await agentSays(agentId, swiftCode);
    const files = writeSnapshotFiles();
    await agentSays(agentId, "План релиза, отчёт о сборке, снимок экрана и лог сервера:");
    await agentSays(agentId, `${files}/release-plan.md`);
    await agentSays(agentId, `${files}/build-report.pdf`);
    await agentSays(agentId, `${files}/screen.png`);
    await agentSays(agentId, `${files}/server.log`);
    const folder = writeAtlas();
    if (folder) {
      await agentSays(agentId, "Документы Atlas лежат здесь:");
      await agentSays(agentId, folder);
    }
    await dev("subagent", { agentId, title: "Mac Catalyst", activity: "Собирает приложение для Mac", status: "running" });
    await dev("narrate", { agentId, text: "Читаю ios/project.yml и проверяю подпись" });
    return folder ? { folder } : {};
  },
  async (agentId) => {
    await agentSays(agentId, "После обновления 2.4.1 пульс на Apple Watch прыгает у 3% пользователей. Нашёл причину: фильтр шумов включается до калибровки.");
    const id = await question(agentId, {
      task: "Релиз 2.4.2",
      context: "Фикс готов и проверен на трёх часах. Ревью в App Store обычно занимает около суток.",
      question: "Откатить 2.4.1 или выпустить хотфикс сегодня?",
      options: ["Откатить", "Подождать до утра"],
      recommendation: "Хотфикс сегодня",
      ifNoAnswer: "В 22:00 отправлю хотфикс на ревью",
      urgent: true,
    });
    const ring = missedCall ? await dev("ring", { agentId, reason: "Краш у 3% пользователей после 2.4.1" }) : null;
    return { question: id, callId: ring?.callId ?? null };
  },
  async (agentId) => {
    await andreiText(agentId, "Подключи Figma, хочу показать демо в звонке");
    await agentReply(agentId, "Нужен токен Figma с доступом к файлу дизайна, запросил ниже. Как только сохранишь, подключу и соберу демо.");
    const threadId = await threadOf(agentId);
    await dev("secret", { agentId, label: "Figma personal access token", reason: "Чтобы RECAPP читал макеты для демо", url: "https://www.figma.com/settings", placeholder: "figd_…" });
    await socket.waitFor((f) => f.t === "message" && f.message.agentId === agentId && f.message.kind === "secret", `${agentId} secret`);
    const agenda = await cli("agenda/add", threadId, { text: "Показывать ли демо прямо в звонке", task: "RECAPP в Crew" }).catch((error) => {
      log(String(error.message));
      return null;
    });
    return { agenda: agenda?.id ?? null };
  },
  async (agentId) => {
    await andreiText(agentId, "Напомни, что я обещал Лене на выходных");
    await agentReply(agentId, "Ты обещал помочь с переездом в субботу к 11:00 и забрать коробки с Ленинского.");
    await andreiPhoto(agentId, "Вот что у меня на экране после обновления: карточка висит поверх часов, а кнопки внизу не нажимаются. Я бы хотел, чтобы здесь вместо одной кнопки были все варианты ответа, сколько их есть в карточке, чтобы я мог не только соглашаться.", ["lock-screen.png", phoneShot()]);
    await andreiPhoto(agentId, "График за ночь", ["pulse.png", chart()]);
    await andreiPhoto(agentId, "", ["pulse-day.png", chart()], ["lock-screen-2.png", phoneShot()]);
    const gifFolder = join(homedir(), "crew-snapshot");
    mkdirSync(gifFolder, { recursive: true });
    const clip = videoFixture("clip.mp4");
    const portrait = videoFixture("portrait.mov");
    if (clip && portrait) {
      writeFileSync(join(gifFolder, "clip.mp4"), clip);
      await andreiPhoto(agentId, "", ["clip.mp4", clip, "video/mp4"]);
      await andreiPhoto(agentId, "Вертикальное видео с телефона", ["portrait.mov", portrait, "video/quicktime"]);
      await agentSays(agentId, "~/crew-snapshot/clip.mp4");
    } else {
      log(`no video fixtures in ${videoFixtures}: the chat has no videos`);
    }
    writeFileSync(join(gifFolder, "loop.gif"), loopGif());
    await andreiPhoto(agentId, "Гифка с экрана", ["loop.gif", loopGif()]);
    await agentSays(agentId, "~/crew-snapshot/loop.gif");
    socket.send({ t: "read", agentId });
    return {};
  },
];

async function agentRequest(frame, label) {
  const nonce = clientId();
  socket.send({ ...frame, nonce });
  const result = await socket.waitFor((f) => f.t === "agent.result" && f.nonce === nonce, label, 60000);
  if (!result.ok) throw new Error(`${label}: ${result.error}`);
  return result.agentId;
}

async function seedNewAgents(snapshot) {
  if (!snapshot.newAgent) {
    log("the server has no newAgent in its snapshot: no created agents");
    return null;
  }
  const created = {
    name: "Marketing",
    look: { shape: "round", color: "orange", crest: "fan" },
    area: "Ведёт маркетинг: сайт, рассылки и посты в соцсетях. Главное: регулярность и цифры, без воды.",
    persona: "Говорит коротко, любит графики.",
  };
  const createdId = await agentRequest({ t: "agent.create", ...created }, "create Marketing");
  log(`created ${createdId}`);
  await socket.waitFor((f) => f.t === "message" && f.message.agentId === createdId && f.message.role === "agent", `${createdId} greeting`, 20000).catch((error) => log(String(error.message)));
  const archived = { name: "Sparrow", look: { shape: "tri", color: "brown", crest: "tuft" }, area: "Старые заметки и архив переписки.", persona: null };
  const archivedId = await agentRequest({ t: "agent.create", ...archived }, "create Sparrow");
  await agentRequest({ t: "agent.archive", agentId: archivedId }, "archive Sparrow");
  log(`created and archived ${archivedId}`);
  return { created: { id: createdId, name: created.name }, archived: { id: archivedId, name: archived.name } };
}

async function seedTodos() {
  const titles = ["Renew the passport", "Book a dentist appointment", "Send the Atlas invoice"];
  const ids = [];
  for (const title of titles) {
    socket.send({ t: "todo.add", title });
    const frame = await socket.waitFor((f) => f.t === "todos" && Array.isArray(f.items) && f.items.some((item) => item.title === title), `to-do ${title}`, 10000);
    ids.push(frame.items.find((item) => item.title === title).id);
  }
  socket.send({ t: "todo.set", id: ids[0], done: true });
  await socket.waitFor((f) => f.t === "todos" && Array.isArray(f.items) && f.items.some((item) => item.id === ids[0] && item.done), `to-do ${ids[0]} done`, 10000);
  return ids;
}

async function waitMissed(agentId, callId) {
  log(`waiting for the call ${callId} to be missed (about a minute)`);
  await socket.waitFor((f) => f.t === "call" && f.call.id === callId && f.call.status === "missed", `${agentId} missed call`, 90000);
}

async function ensureThread(agentId) {
  const agent = (await agentsNow()).find((item) => item.id === agentId);
  if (agent?.threadId) return agent.threadId;
  await andreiText(agentId, "Как дела?");
  return threadOf(agentId);
}

async function seedFlock(agents) {
  const ids = agents.map((agent) => agent.id);
  const roles = ["rvn", "claude-workers", "heartbit", "recapp", "chats"];
  const cast = {};
  for (const role of roles) if (ids.includes(role)) cast[role] = role;
  const spare = ids.filter((id) => !Object.values(cast).includes(id));
  roles.forEach((role, n) => {
    cast[role] ??= spare.shift() ?? ids[n % ids.length];
  });
  const { rvn, heartbit, recapp, chats } = cast;
  const workers = cast["claude-workers"];
  const soft = (label) => (error) => log(`${label}: ${error.message}`);
  const peer = (from, to, text) => (from === to ? null : dev("peer", { from, to, text }).catch(soft("peer")));

  const migration = await dev("subagent", { agentId: rvn, title: "Миграция отчётов на новый API", activity: "Прогоняю тесты после переноса эндпоинтов", status: "running" });
  await dev("helper", { threadId: migration.threadId, title: "Review the migration diff", status: "running", progress: "Running npm test -- reports" });
  await dev("helper", { threadId: migration.threadId, title: "Check the November export", status: "completed", result: "**Сверка сходится** до копейки, дублей нет" });
  await dev("bg-task", { threadId: migration.threadId, description: "Wait for CI on the migration branch", command: "gh run watch 4821 --exit-status" });
  const orchestrator = await dev("thread", { agentId: rvn, title: "RVN orchestrator", running: true, text: "Следи за тикетами" });
  for (const text of ["Статус по миграции?", "Андрей просит показать план до вечера", "Ок, жду PR"]) {
    await dev("thread-message", { threadId: migration.threadId, fromThreadId: orchestrator.threadId, text }).catch(soft("thread-message"));
  }

  const workersThread = await ensureThread(workers);
  const flock = await dev("subagent", { agentId: workers, title: "Карта птиц: дерево тредов", activity: "Рисую ветки и связи", status: "running" });
  const server = await dev("helper", { threadId: flock.threadId, title: "Server: tree endpoint", origin: "app_owned", status: "running", progress: "Running node --test test/tree.test.ts" });
  if (server.childThreadId) await dev("helper", { threadId: server.childThreadId, title: "Measure the T3 queries", status: "running", progress: "Timing 200 tree builds" });
  await dev("helper", { threadId: flock.threadId, title: "Review the layout", status: "completed", result: "Two must-fix, three minor" });
  await dev("bg-task", { threadId: flock.threadId, description: "Wait for the iOS build", command: "gh run watch --exit-status" });
  const chatsThread = await ensureThread(chats);
  await dev("helper", { threadId: chatsThread, title: "Research T3 child threads", status: "running", progress: "Reading the T3 client bundle" });
  await dev("thread-message", { threadId: migration.threadId, fromThreadId: workersThread, text: "Проверь отчёты после миграции" }).catch(soft("thread-message"));

  const heartbitThread = await ensureThread(heartbit);
  await dev("helper", { threadId: heartbitThread, title: "Hotfix 2.4.2: App Store review notes", status: "waiting", progress: "Waiting for the App Store Connect key" });
  await dev("helper", { threadId: heartbitThread, title: "Reproduce the pulse jumps", status: "failed", result: "Simulator has no heart sensor" });

  const recappThread = await ensureThread(recapp);
  const drafts = ["Draft the demo script", "Record the walkthrough", "Cut the intro", "Check the subtitles", "Export the poster", "Collect the PR links", "Write the recap", "Upload the video"];
  for (const title of drafts) await dev("helper", { threadId: recappThread, title, status: "completed", result: "Готово" });

  await peer(rvn, workers, "Можно ли показывать дерево тредов в Crew?");
  await peer(workers, rvn, "Да, делаю");
  await peer(recapp, heartbit, "Пришли скриншоты пульса для демо");
  return { ...cast, migration: migration.threadId, orchestrator: orchestrator.threadId };
}

async function keepBusy(agents, seconds) {
  await dev("auto-reply-delay", { ms: 60 * 60 * 1000 });
  for (const agent of agents) await andreiText(agent.id, "Проверь сборку и тесты, пожалуйста");
  const until = Date.now() + seconds * 1000;
  for (let n = 1; Date.now() < until; n++) {
    for (const agent of agents) {
      await dev("narrate", { agentId: agent.id, text: `Шаг ${n}: читаю логи сборки и сверяю отчёт` }).catch((error) => log(String(error.message)));
    }
    await sleep(300);
  }
  for (const agent of agents) await agentReply(agent.id, "Проверил: сборка и тесты зелёные.");
  await dev("auto-reply-delay", { ms: 1000 });
}

try {
  await waitHealthy();
  const agents = await agentsNow();
  if (agents.length === 0) throw new Error("the server has no agents");
  socket = new Socket(socketUrl);
  await socket.opened();
  const snapshot = await socket.waitFor((f) => f.t === "snapshot", "snapshot");
  if (flood > 0) {
    await floodChats(agents, flood);
    socket.ws.close();
    process.exit(0);
  }
  if (busy > 0) {
    await keepBusy(agents, busy);
    socket.ws.close();
    process.exit(0);
  }
  if (flockOnly) {
    await dev("auto-reply-delay", { ms: 6 * 60 * 60 * 1000 });
    const flock = await seedFlock(agents);
    await dev("auto-reply-delay", { ms: 1000 });
    socket.ws.close();
    const text = JSON.stringify({ server: base, flock }, null, 2);
    if (out) writeFileSync(out, `${text}\n`);
    console.log(text);
    process.exit(0);
  }
  await dev("auto-reply-delay", { ms: 6 * 60 * 60 * 1000 });
  if (history > 0) {
    for (const agent of agents) {
      if (historyAgents.length > 0 && !historyAgents.includes(agent.id)) continue;
      const photoId = await upload(agent.id, "history.png", chart());
      log(`history of ${history} messages on ${agent.id}`);
      await seedHistory(agent.id, history, photoId);
    }
  }
  const search = oldChat ? seedOldChat(agents[0].id) : null;
  const results = [];
  for (let i = 0; i < scenarios.length; i++) {
    const agent = agents[i % agents.length];
    log(`scenario ${i + 1} on ${agent.id}`);
    results.push({ agentId: agent.id, ...(await scenarios[i](agent.id)) });
  }
  const todos = await seedTodos().catch((error) => {
    log(`to-dos: ${error.message}`);
    return null;
  });
  await dev("auto-reply-delay", { ms: 1000 });
  const made = newAgents
    ? await seedNewAgents(snapshot).catch((error) => {
        log(`new agents: ${error.message}`);
        return null;
      })
    : null;
  for (const result of results) {
    if (result.callId) await waitMissed(result.agentId, result.callId);
  }
  const ask = results.find((result) => result.question);
  const summary = {
    server: base,
    socket: socketUrl,
    agents: agents.map((agent) => agent.id),
    question: ask ? { agentId: ask.agentId, questionId: ask.question, url: `crew://question?agent=${encodeURIComponent(ask.agentId)}&id=${encodeURIComponent(ask.question)}` } : null,
    folder: results.find((result) => result.folder) ?? null,
    scenarios: results,
    newAgents: made,
    todos,
    search,
  };
  await sleep(500);
  socket.ws.close();
  const text = JSON.stringify(summary, null, 2);
  if (out) writeFileSync(out, `${text}\n`);
  console.log(text);
} catch (error) {
  console.error(error);
  socket?.ws.close();
  process.exitCode = 1;
}
