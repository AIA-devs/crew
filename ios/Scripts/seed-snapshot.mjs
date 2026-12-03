import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
const socketUrl = `${base.replace(/^http/, "ws")}/ws`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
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
  const res = await fetch(`${base}/api/dev/${command}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!json.ok) throw new Error(`${command}: ${json.error}`);
  return json;
}

async function cli(command, threadId, body) {
  const tokenFile = home ? join(home, "cli-token") : "";
  if (!tokenFile || !existsSync(tokenFile)) return null;
  const token = readFileSync(tokenFile, "utf8").trim();
  const res = await fetch(`${base}/api/cli/${command}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-crew-thread": threadId }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!json.ok) throw new Error(`cli ${command}: ${json.error}`);
  return json;
}

class Socket {
  constructor(url) {
    this.frames = [];
    this.waiters = [];
    this.ws = new WebSocket(url);
    this.ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const frame = JSON.parse(data.toString());
      this.frames.push(frame);
      for (const waiter of this.waiters.slice()) {
        if (waiter.pred(frame)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.ok(frame);
        }
      }
    });
  }
  opened() {
    return new Promise((ok, fail) => {
      this.ws.once("open", ok);
      this.ws.once("error", fail);
    });
  }
  waitFor(pred, label, ms = 20000) {
    const seen = this.frames.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((ok, fail) => {
      const waiter = { pred, ok };
      this.waiters.push(waiter);
      setTimeout(() => {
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
  const res = await fetch(`${base}/api/dev/state`);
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

async function upload(agentId, name, bytes) {
  const res = await fetch(`${base}/api/files?agent=${encodeURIComponent(agentId)}&name=${encodeURIComponent(name)}`, { method: "POST", headers: { "content-type": "image/png" }, body: bytes });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!json.ok) throw new Error(`upload ${name}: ${json.error}`);
  return json.file.id;
}

async function andreiPhoto(agentId, text, ...photos) {
  const ids = [];
  for (const [name, bytes] of photos) ids.push(await upload(agentId, name, bytes));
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
    await dev("subagent", { agentId, title: "Mac Catalyst", activity: "Собирает приложение для Mac", status: "running" });
    await dev("narrate", { agentId, text: "Читаю ios/project.yml и проверяю подпись" });
    return {};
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
    socket.send({ t: "read", agentId });
    return {};
  },
];

async function waitMissed(agentId, callId) {
  log(`waiting for the call ${callId} to be missed (about a minute)`);
  await socket.waitFor((f) => f.t === "call" && f.call.id === callId && f.call.status === "missed", `${agentId} missed call`, 90000);
}

try {
  await waitHealthy();
  const agents = await agentsNow();
  if (agents.length === 0) throw new Error("the server has no agents");
  socket = new Socket(socketUrl);
  await socket.opened();
  await socket.waitFor((f) => f.t === "snapshot", "snapshot", 10000);
  await dev("auto-reply-delay", { ms: 6 * 60 * 60 * 1000 });
  const results = [];
  for (let i = 0; i < scenarios.length; i++) {
    const agent = agents[i % agents.length];
    log(`scenario ${i + 1} on ${agent.id}`);
    results.push({ agentId: agent.id, ...(await scenarios[i](agent.id)) });
  }
  await dev("auto-reply-delay", { ms: 1000 });
  for (const result of results) {
    if (result.callId) await waitMissed(result.agentId, result.callId);
  }
  const ask = results.find((result) => result.question);
  const summary = {
    server: base,
    socket: socketUrl,
    agents: agents.map((agent) => agent.id),
    question: ask ? { agentId: ask.agentId, questionId: ask.question, url: `crew://question?agent=${encodeURIComponent(ask.agentId)}&id=${encodeURIComponent(ask.question)}` } : null,
    scenarios: results,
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
