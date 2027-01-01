#!/usr/bin/env -S node --no-warnings
import { fstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { applyEnvFile, cleanOwnerName } from "../server/config.ts";
import { CliError, commandTable, type Parsed, readCommand } from "./commands.ts";
import { PROJECT_TEXT } from "../server/texts.ts";
import { presentationInput } from "./presentation.ts";

const STDIN_WAIT_MS = 10_000;

function home(): string {
  const raw = process.env.CREW_HOME || "~/crew";
  const expanded = raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  return isAbsolute(expanded) ? expanded : resolve(expanded);
}

async function readStdin(what: string): Promise<string> {
  if (process.stdin.isTTY) throw new CliError(`${what} expected on stdin`);
  const chunks: Buffer[] = [];
  const giveUp = () => {
    if (chunks.length === 0) process.stdin.destroy(new CliError(`${what} expected on stdin, and nothing came in ${STDIN_WAIT_MS / 1000} s`));
  };
  const wait = fstatSync(0).isSocket() ? setTimeout(() => setImmediate(giveUp), STDIN_WAIT_MS) : undefined;
  try {
    for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  } finally {
    clearTimeout(wait);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function flag(parsed: Parsed, name: string): string | undefined {
  const value = parsed.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

function requireFlag(parsed: Parsed, name: string): string {
  const value = flag(parsed, name);
  if (!value || !value.trim()) throw new CliError(`--${name} <text> is required`);
  return value;
}

async function textArg(parts: string[], what: string): Promise<string> {
  if (parts.length === 1 && parts[0] === "-") return readStdin(what);
  const text = parts.join(" ");
  if (!text.trim()) throw new CliError(`${what} is required (or - to read it from stdin)`);
  return text;
}

async function call(command: string, body: Record<string, unknown>): Promise<string> {
  const thread = process.env.T3CODE_THREAD_ID;
  if (!thread) throw new CliError("T3CODE_THREAD_ID is not set; run crew inside a Crew agent thread");
  return post(`/api/cli/${command}`, body, { "x-crew-thread": thread });
}

async function post(path: string, body: Record<string, unknown>, extra: Record<string, string>, unknown?: string): Promise<string> {
  let token: string;
  try {
    token = readFileSync(join(home(), "cli-token"), "utf8").trim();
  } catch {
    throw new CliError(`cannot read ${join(home(), "cli-token")}; is the Crew server set up?`);
  }
  const base = `http://127.0.0.1:${process.env.CREW_PORT || "4830"}`;
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...extra },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    throw new CliError(`Crew server is not reachable at ${base}: ${(error as Error).message}`);
  }
  if (response.status === 404 && unknown) throw new CliError(unknown);
  let json: { ok?: boolean; text?: string; error?: string };
  try {
    json = (await response.json()) as typeof json;
  } catch {
    throw new CliError(`Crew server answered ${response.status} without JSON`);
  }
  if (!response.ok || !json.ok) throw new CliError(json.error || `Crew server answered ${response.status}`);
  return json.text ?? "ok";
}

async function main(argv: string[]): Promise<string> {
  const asked = readCommand(commandTable(cleanOwnerName(process.env.CREW_OWNER_NAME)), argv);
  return "help" in asked ? asked.help : run(asked.command, asked.parsed);
}

async function run(command: string, parsed: Parsed): Promise<string> {
  const { positional } = parsed;
  switch (command) {
    case "draw":
    case "demo":
      return call(command, await presentationInput(command, parsed, readStdin));
    case "meeting invite":
      if (positional.length !== 1) throw new CliError("usage: crew meeting invite <target>");
      return call("meeting", { target: positional[0] });
    case "meeting assign": {
      const [target, taskId, ...words] = positional;
      if (!target || !taskId || !words.length) throw new CliError("usage: crew meeting assign <target> <task-id> <text>|-");
      return call("meeting", { target, taskId, text: await textArg(words, "assignment") });
    }
    case "transfer": {
      const thread = flag(parsed, "thread")?.trim();
      const target = positional[0]?.trim();
      if (thread !== undefined ? !thread || positional.length : positional.length !== 1 || !target) {
        throw new CliError("usage: crew transfer <agent>|back|<Server>[/<agent>] [--note <text>], or crew transfer --thread <id> [--note <text>]");
      }
      return call("transfer", { ...(thread ? { thread } : { target }), note: flag(parsed, "note") ?? null });
    }
    case "directory":
      if (positional.length > 1 || positional[0]?.startsWith("-")) throw new CliError("usage: crew directory [<Server>]");
      return call("directory", { server: positional[0] ?? null });
    case "project": {
      const [action, id] = positional;
      if (!action || !["create", "list", "archive", "restore", "remove"].includes(action) || positional.length !== (action === "list" ? 1 : 2) ||
          (action !== "create" && (parsed.flags.has("title") || parsed.flags.has("about"))) || (action !== "list" && parsed.flags.has("all"))) {
        throw new CliError(PROJECT_TEXT.usage);
      }
      return call("project", { command: action, id, title: flag(parsed, "title") ?? null, about: flag(parsed, "about") ?? null, on: flag(parsed, "on") ?? null, all: parsed.flags.has("all") });
    }
    case "say":
      return call("say", { text: await textArg(positional, "message") });
    case "original":
      return call("original", { text: await textArg(positional, "prompt") });
    case "notify": {
      const [agent, ...words] = positional;
      if (!agent || words.length === 0) throw new CliError("usage: crew notify <agent> [--sub <id>] [--from <name>] [--re <id>] <text>|-");
      const body = { agent, from: flag(parsed, "from") ?? "", re: flag(parsed, "re") ?? "", text: await textArg(words, "message") };
      const sub = flag(parsed, "sub");
      if (sub === undefined) return post("/api/notify", body, {});
      return post("/api/notify/sub", { ...body, sub }, {}, "nothing was sent: the running Crew server does not know --sub yet, it will after its next restart");
    }
    case "devices":
      if (positional.length > 0) throw new CliError("usage: crew devices");
      return post("/api/devices", {}, {});
    case "push-test": {
      const text = positional.join(" ").trim();
      return post("/api/push-test", parsed.flags.has("card") ? { text, card: true } : { text }, {});
    }
    case "push-log": {
      const count = positional[0];
      if (positional.length > 1 || (count !== undefined && !/^[1-9]\d{0,5}$/.test(count))) throw new CliError("usage: crew push-log [N]");
      return post("/api/push-log", count === undefined ? {} : { limit: Number(count) }, {});
    }
    case "diag": {
      const count = positional[0];
      if (positional.length > 1 || (count !== undefined && !/^[1-9]\d{0,5}$/.test(count))) throw new CliError("usage: crew diag [N] [--call <callId>|--agent <id>]");
      return post("/api/diag", { ...(count === undefined ? {} : { limit: Number(count) }), callId: flag(parsed, "call") ?? null, agentId: flag(parsed, "agent") ?? null }, {});
    }
    case "app-log": {
      const count = positional[0];
      const mac = parsed.flags.has("mac");
      const iphone = parsed.flags.has("iphone");
      if (positional.length > 1 || (count !== undefined && !/^[1-9]\d{0,5}$/.test(count)) || (mac && iphone)) throw new CliError("usage: crew app-log [N] [--since <when>] [--until <when>] [--mac|--iphone] [--launch <id>]");
      return post("/api/app-log", { ...(count === undefined ? {} : { limit: Number(count) }), since: flag(parsed, "since") ?? null, until: flag(parsed, "until") ?? null, app: mac ? "mac" : iphone ? "iphone" : null, launch: flag(parsed, "launch") ?? null }, {});
    }
    case "ask": {
      const raw = await readStdin("question JSON");
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new CliError("stdin is not valid JSON");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new CliError("stdin must be a JSON object");
      return call("ask", body as Record<string, unknown>);
    }
    case "close": {
      const questionId = positional[0];
      if (!questionId || !/^q\d+$/.test(questionId)) throw new CliError("usage: crew close <qid> --answer <text>");
      return call("close", { questionId, answer: requireFlag(parsed, "answer") });
    }
    case "recall": {
      const topic = positional[0];
      if (!topic) throw new CliError("usage: crew recall <slug> [--messages N]");
      const count = flag(parsed, "messages");
      return call("recall", { topic, messages: count ? Number(count) : 12 });
    }
    case "call":
      return call("call", { reason: requireFlag(parsed, "reason") });
    case "model": {
      if (!positional.length) return call("model", {});
      const model = positional[0];
      if (positional.length !== 1 || !model) throw new CliError("usage: crew model <choice>");
      return call("model", { model });
    }
    case "voice":
      if (!positional.length) return call("voice", {});
      if (positional.length !== 1 || !positional[0]) throw new CliError("usage: crew voice <id>");
      return call("voice", { voiceId: positional[0] });
    case "reset":
      return call("reset", { reason: requireFlag(parsed, "reason") });
    case "status":
      return call("status", {});
    case "sleep": {
      const mode = positional[0];
      if (positional.length !== 1 || (mode !== "on" && mode !== "off")) throw new CliError("usage: crew sleep on|off");
      return call("sleep", { on: mode === "on" });
    }
    case "bg": {
      const model = flag(parsed, "model");
      const instance = flag(parsed, "instance");
      if (model !== undefined && !["sonnet", "haiku", "opus", "fable"].includes(model)) throw new CliError("--model must be sonnet, haiku, opus or fable");
      if (instance !== undefined && !instance.trim()) throw new CliError("--instance needs a T3 provider instance (crew sub instance lists them)");
      const text = positional.length === 0 ? await readStdin("job text") : await textArg(positional, "job text");
      if (!text.trim()) throw new CliError('usage: crew bg [--model sonnet|haiku|opus|fable] [--instance <name>] "<what to do>" (or the text on stdin)');
      return call("bg", { text, ...(model ? { model } : {}), ...(instance ? { instance } : {}) });
    }
    case "tell": {
      const [agent, ...words] = positional;
      const usage = "usage: crew tell <agent> [--task <slug>] <text>|- (or the text on stdin)";
      if (!agent) throw new CliError(usage);
      const text = words.length === 0 ? await readStdin("message") : await textArg(words, "message");
      if (!text.trim()) throw new CliError(usage);
      return call("tell", { agent, task: flag(parsed, "task") ?? null, text });
    }
    case "reply": {
      const [id, ...words] = positional;
      const usage = "usage: crew reply <t-id> [--task <slug>] <text>|- (or the text on stdin)";
      if (!id) throw new CliError(usage);
      const text = words.length === 0 ? await readStdin("message") : await textArg(words, "message");
      if (!text.trim()) throw new CliError(usage);
      return call("reply", { id, task: flag(parsed, "task") ?? null, text });
    }
    case "agent create": {
      const name = flag(parsed, "name");
      const project = flag(parsed, "project")?.trim();
      if (positional.length > 0 || !name?.trim() || !project) throw new CliError('usage: crew agent create --name <id> --project <path> [--title "<display name>"] [--thread <T3 thread id or link>] [--description "<one line>"] [--model opus|fable] [--brief]');
      const model = flag(parsed, "model");
      if (model !== undefined && model !== "opus" && model !== "fable") throw new CliError("--model must be opus or fable");
      let brief: string | null = null;
      if (parsed.flags.has("brief")) {
        brief = await readStdin("brief");
        if (!brief.trim()) throw new CliError("the brief on stdin is empty");
      }
      return call("agent/create", { name, title: flag(parsed, "title") ?? null, project: project.startsWith("~") || isAbsolute(project) ? project : resolve(project), thread: flag(parsed, "thread") ?? null, description: flag(parsed, "description") ?? null, model: model ?? null, brief });
    }
    case "remember": {
      if (parsed.flags.has("rule") === parsed.flags.has("fact") || positional.length === 0) throw new CliError('usage: crew remember --rule|--fact [--words "<his words>"] [--replace "<line>"] <text>|-');
      return call("memory/remember", { rule: parsed.flags.has("rule"), text: await textArg(positional, "text"), words: flag(parsed, "words") ?? null, replace: flag(parsed, "replace") ?? null });
    }
    case "note": {
      const kinds = ["state", "decision", "fact"].filter((name) => parsed.flags.has(name));
      const [slug, ...words] = positional;
      if (kinds.length !== 1 || !slug || words.length === 0) throw new CliError('usage: crew note <slug> --state|--decision|--fact [--words "<his words>"] [--replace "<line>"] <text>|-');
      return call("memory/note", { slug, kind: kinds[0], text: await textArg(words, "text"), words: flag(parsed, "words") ?? null, replace: flag(parsed, "replace") ?? null });
    }
    case "forget": {
      if (positional.length === 0) throw new CliError('usage: crew forget [--words "<his words>"] "<line>"');
      return call("memory/forget", { line: await textArg(positional, "line"), words: flag(parsed, "words") ?? null });
    }
    case "task close": {
      const [slug, ...words] = positional;
      if (!slug || words.length === 0) throw new CliError("usage: crew task close <slug> <line for the log>|-");
      return call("task/close", { slug, text: await textArg(words, "text") });
    }
    case "task trim": {
      const [slug, ...extra] = positional;
      if (!slug || extra.length > 0) throw new CliError("usage: crew task trim <slug>");
      return call("task/trim", { slug });
    }
    case "agenda add":
      if (positional.length === 0) throw new CliError("usage: crew agenda add [--task <slug>] <text>|-");
      return call("agenda/add", { text: await textArg(positional, "text"), task: flag(parsed, "task") ?? null });
    case "agenda done":
      if (positional.length === 0) throw new CliError("usage: crew agenda done <id> [<id>…]");
      return call("agenda/done", { ids: positional });
    case "agenda list":
      return call("agenda/list", {});
    case "todo add":
      if (positional.length === 0) throw new CliError("usage: crew todo add <title>|-");
      return call("todo/add", { title: await textArg(positional, "title") });
    case "todo done":
    case "todo undone":
    case "todo remove":
      if (positional.length === 0) throw new CliError(`usage: crew ${command} <id> [<id>…]`);
      return call(command.replace(" ", "/"), { ids: positional });
    case "todo rename": {
      const [id, ...words] = positional;
      if (!id || words.length === 0) throw new CliError("usage: crew todo rename <id> <title>|-");
      return call("todo/rename", { id, title: await textArg(words, "title") });
    }
    case "later": {
      const usage = "usage: crew later --at <when> | --every <rule> [--until <when>] [--task <slug>] <text>|-";
      const at = flag(parsed, "at");
      const every = flag(parsed, "every");
      if (!at === !every || positional.length === 0) throw new CliError(usage);
      return call("later/add", { at: at ?? null, every: every ?? null, until: flag(parsed, "until") ?? null, task: flag(parsed, "task") ?? null, text: await textArg(positional, "text") });
    }
    case "watch": {
      const check = flag(parsed, "check");
      if (!check?.trim() || positional.length === 0) throw new CliError("usage: crew watch --check <command> [--every 5m] [--for 7d] [--task <slug>] <text>|-");
      return call("watch/add", { check, every: flag(parsed, "every") ?? null, for: flag(parsed, "for") ?? null, task: flag(parsed, "task") ?? null, text: await textArg(positional, "text") });
    }
    case "todo list":
    case "later list":
    case "watch list":
      if (positional.length > 0) throw new CliError(`usage: crew ${command}`);
      return call(command.replace(" ", "/"), {});
    case "later cancel":
    case "watch cancel":
      if (positional.length === 0) throw new CliError(`usage: crew ${command} <id> [<id>…] (r12 for a reminder, w3 for a watcher)`);
      return call("schedule/cancel", { ids: positional });
    case "sub start": {
      const title = requireFlag(parsed, "title");
      const model = flag(parsed, "model");
      if (model && model !== "opus" && model !== "fable") throw new CliError("--model must be opus or fable");
      const instance = flag(parsed, "instance");
      if (instance !== undefined && !instance.trim()) throw new CliError("--instance needs a T3 provider instance (crew sub instance lists them)");
      const brief = await readStdin("brief");
      if (!brief.trim()) throw new CliError("the brief on stdin is empty");
      return call("sub/start", { title, model: model ?? null, noWorktree: parsed.flags.has("no-worktree"), base: flag(parsed, "base") ?? null, task: flag(parsed, "task") ?? null, brief, ...(instance ? { instance } : {}) });
    }
    case "sub instance": {
      const reset = parsed.flags.has("reset");
      if (reset && positional.length > 0) throw new CliError("usage: crew sub instance [<name> [<next>…]|--reset]");
      return call("sub/instance", reset ? { reset: true } : positional.length > 0 ? { instances: positional } : {});
    }
    case "sub switch": {
      const [id, instance, ...extra] = positional;
      if (!id || !instance || extra.length > 0) throw new CliError("usage: crew sub switch <id> <instance>");
      return call("sub/switch", { id, instance });
    }
    case "sub send": {
      const [id, ...words] = positional;
      if (!id) throw new CliError("usage: crew sub send [--force] <id> <text>|-");
      return call("sub/send", { id, text: await textArg(words, "message"), ...(parsed.flags.has("force") ? { force: true } : {}) });
    }
    case "sub list":
      return call("sub/list", {});
    case "sub show": {
      const id = positional[0];
      if (!id) throw new CliError("usage: crew sub show <id> [--messages N]");
      const count = flag(parsed, "messages");
      return call("sub/show", { id, messages: count ? Number(count) : 6 });
    }
    case "sub link": {
      const thread = positional[0];
      if (!thread) throw new CliError("usage: crew sub link <thread id or T3 link> [--task <slug>] [--title <t>]");
      return call("sub/link", { thread, task: flag(parsed, "task") ?? null, title: flag(parsed, "title") ?? null });
    }
    case "sub park": {
      const id = positional[0];
      const reason = flag(parsed, "reason");
      if (!id || positional.length > 1 || (reason !== undefined && !reason.trim())) throw new CliError("usage: crew sub park <id> [--reason <text>]");
      return call("sub/park", { id, ...(reason ? { reason } : {}) });
    }
    case "sub done":
    case "sub stop": {
      const id = positional[0];
      if (!id) throw new CliError(`usage: crew ${command} <id> [--unmerged]`);
      return call(command.replace(" ", "/"), { id, ...(parsed.flags.has("unmerged") ? { unmerged: true } : {}) });
    }
    default:
      throw new CliError(`unknown command ${command} (crew --help)`);
  }
}

applyEnvFile();

main(process.argv.slice(2)).then(
  (out) => {
    process.stdout.write(out.endsWith("\n") ? out : `${out}\n`);
  },
  (error: Error) => {
    process.stderr.write(`crew: ${error instanceof CliError ? error.message : error.message || String(error)}\n`);
    process.exitCode = 1;
  },
);
