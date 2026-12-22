#!/usr/bin/env -S node --no-warnings
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { applyEnvFile, cleanOwnerName } from "../server/config.ts";

const help = (owner: string) => `crew: talk to Crew from a super agent thread

  crew say <text>|-                       post a message to ${owner} right now (mid-turn)
  crew original <prompt>|-               send the requested prompt to this voice chat's original T3 thread
  crew ask                                post a question card (JSON on stdin), prints its id
  crew close <qid> --answer <text>        close a card ${owner} answered in conversation
  crew call --reason <text>               ring ${owner} (blocked or urgent only), prints the call id
  crew sub start --title <t> --task <slug> [--model opus|fable] [--no-worktree] [--base <ref>] [--instance <name>]
                                          start a sub-agent (brief on stdin); prints <id> starting at once;
                                          the id works in every sub command, and a failed start comes back
                                          as a [Sub-agent …] event; --instance picks the T3 provider instance
                                          (a Claude subscription) for this one
  crew bg [--model sonnet|haiku|opus|fable] [--instance <name>] <text>|-
                                          quick background job (look-up, simple command) on a fast model: a
                                          sub-agent in the project folder, prints <id> starting «title»; its
                                          result comes back as an event, then Crew marks it done and archives it
  crew sub instance [<name>|--reset]      the T3 provider instance your new sub-agents and bg jobs start on:
                                          without arguments it and every Claude instance with its usage left;
                                          <name> makes it your default, --reset goes back to the configured one
  crew sub switch <id> <instance>         move a sub-agent to another instance between turns (its brief and
                                          state go along); one paused by a usage limit continues there at once
  crew sub send [--force] <id> <text>|-   message a sub-agent: into its running turn at once, or a new turn
                                          when it is idle (held until its thread has started, or until a
                                          T3 prompt its turn waits on is answered); refused
                                          when its context is over 400k tokens: start a fresh one, or
                                          --force for an answer or correction of its current work
  crew sub list                           your sub-agents: id, state, run status, last activity, title
  crew sub show <id> [--messages N]       a sub-agent's latest messages (default 6)
  crew sub done <id> | crew sub stop <id> mark a sub-agent done or stopped; Crew removes its worktree when
                                          that is clean and merged, else says what it kept and why
  crew sub park <id> [--reason <text>]    a sub-agent that idles by design until events reach it (a lead
                                          waiting for its pipeline): the watchdog stops reporting it idle
                                          until it starts a new turn; stuck or failed runs are still reported
  crew sub link <thread id or T3 link> [--task <slug>] [--title <t>]
                                          follow a thread started outside Crew: listed as linked, its turn
                                          ends come back as [Linked thread …] events; Crew never writes to it
  crew tell <agent> [--task <slug>] <text>|-
                                          a message to another super agent (its id or name; the text may come
                                          on stdin), prints the conversation id (t7); its answer comes back as
                                          an [Agent …] message
  crew reply <t-id> [--task <slug>] <text>|-
                                          answer in that conversation; at most 12 messages per conversation,
                                          20 per hour from you
  crew agent create --name <id> --project <path> [--title "<display name>"] [--thread <T3 thread id or link>]
                    [--description "<one line>"] [--model opus|fable] [--brief]
                                          a new super agent, only when ${owner} asks for a separate agent: in
                                          your project folder or a folder inside it; --thread makes an existing
                                          thread of yours its conversation (else it starts a fresh one);
                                          --brief reads a first brief from stdin into its memory
  crew remember --rule --words "<his words>" [--replace "<line>"] <text>|-
                                          how ${owner} wants things done, for good: into memory.md with his own
                                          words and the date; --replace takes the place of an older line
  crew remember --fact [--words "<his words>"] [--replace "<line>"] <text>|-
                                          a lasting fact of your area, into memory.md
  crew note <slug> --state|--decision|--fact [--words "<his words>"] [--replace "<line>"] <text>|-
                                          into tasks/<slug>.md, in the right place with the date; --state takes
                                          the place of the whole State, and the one before it is kept in
                                          closed/earlier/; the file is made when it is missing.
                                          remember and note answer with lines of similar wording
  crew forget [--words "<his words>"] "<line>"
                                          he wants it forgotten: takes the line out of your memory for good
  crew task close <slug> <text>|-         the task is finished: its file goes to closed/, <text> into log.md
  crew task trim <slug>                   moves the oldest lines of a task file over its budget to closed/
  crew agenda add [--task <slug>] <text>|-
                                          put something ready on your list to discuss with ${owner}; prints its id
  crew agenda done <id> [<id>…]           take items off the list once discussed or no longer needed
  crew agenda list                        your open list to discuss
  crew todo add <title>|-                 ${owner}'s own to-do list (the Tasks tab of his apps), changed only when
                                          he asks: add a task, a short title in his words; prints its id (t12)
  crew todo done <id> [<id>…]             tick tasks off his list
  crew todo undone <id> [<id>…]           open ticked tasks again
  crew todo rename <id> <title>|-         change a task's title
  crew todo remove <id> [<id>…]           delete tasks from his list
  crew todo list                          his list: open tasks, then the 20 most recently done, with their ids
  crew later --at <when> [--task <slug>] <text>|-
                                          wake me once at a time in your time zone ("thu 10:00", "18:00",
                                          "2026-12-04 10:00", "tomorrow 09:30", "+2h"); prints its id (r12)
  crew later --every <rule> [--until <when>] [--task <slug>] <text>|-
                                          wake me repeatedly ("mon 10:00", "mon,thu 09:30", "weekdays 09:00",
                                          "daily 09:00", or every "2h", at least 15m)
  crew later list                         your reminders
  crew watch --check <command> [--every 5m] [--for 7d] [--task <slug>] <text>|-
                                          Crew runs the command every few minutes in your project folder
                                          (exit 0 = it happened, 1 = not yet, else a failed check) and wakes
                                          you when it exits 0, or when --for runs out; prints its id (w3)
  crew watch list                         your watchers with their checks
  crew later cancel <id> [<id>…]          cancel reminders (r12) or watchers (w3); crew watch cancel too
  crew sleep on|off                       ${owner}'s sleep mode: alerts arrive quietly, only a call rings
  crew recall <slug> [--messages N]       the last chat messages filed under a topic, word for word
  crew model opus|fable                   your model, from your next message on
  crew reset --reason <text>              drop a context that has gone wrong, after this turn
  crew status                             open questions, sub-agents, lists, context size, model

  crew notify <agent> [--from <name>] [--re <id>] <text>|-
                                          from any local tool: hand a message to a super agent as an event
  crew devices                            from any local tool: push state, the registered iPhones and the
                                          connected clients with their presence
  crew push-test [text]                   from any local tool: a test alert to every iPhone with an APNs token,
                                          one line per device with the APNs status and reason
  crew push-test --card [question]        from any local tool: a test question card on the lock screen of every
                                          iPhone that can show one, ended after 2 minutes; one line per device
  crew push-log [N]                       from any local tool: the last N (default 20) push, push-suppressed,
                                          push-skipped, push-config and client-diag events, one line each
  crew diag [N] [--call <callId>|--agent <id>]
                                          from any local tool: the last N (default 40) call-diag, client-diag,
                                          call-turn and call-say events, one line each, for one call or agent if given
  crew app-log [N] [--since <when>] [--until <when>] [--mac|--iphone] [--launch <id>]
                                          from any local tool: app diagnostics of the Mac and iPhone apps
                                          (window, hangs, crashes) for a time window, oldest first, the last N
                                          (default 200); <when>: 90s, 30m, 2h or 3d ago, the last 14:05[:30],
                                          2026-12-04 14:05[:30] in Crew's time zone, or ISO with Z or an offset
ask JSON: {"task", "context", "question", "options": [..], "recommendation", "ifNoAnswer", "urgent": false}`;

class CliError extends Error {}

function home(): string {
  const raw = process.env.CREW_HOME || "~/crew";
  const expanded = raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  return isAbsolute(expanded) ? expanded : resolve(expanded);
}

async function readStdin(what: string): Promise<string> {
  if (process.stdin.isTTY) throw new CliError(`${what} expected on stdin`);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

type Parsed = { positional: string[]; flags: Map<string, string | true> };

function parse(args: string[], valued: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("--") && arg.length > 2) {
      const eq = arg.indexOf("=");
      const name = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
      if (eq > 0) flags.set(name, arg.slice(eq + 1));
      else if (valued.includes(name)) {
        const value = args[i + 1];
        if (value === undefined) throw new CliError(`--${name} needs a value`);
        flags.set(name, value);
        i += 1;
      } else flags.set(name, true);
    } else positional.push(arg);
  }
  return { positional, flags };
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

async function post(path: string, body: Record<string, unknown>, extra: Record<string, string>): Promise<string> {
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
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h" || command === "help") return help(cleanOwnerName(process.env.CREW_OWNER_NAME));
  switch (command) {
    case "say":
      return call("say", { text: await textArg(rest, "message") });
    case "original":
      return call("original", { text: await textArg(rest, "prompt") });
    case "notify": {
      const parsed = parse(rest, ["from", "re"]);
      const [agent, ...words] = parsed.positional;
      if (!agent || words.length === 0) throw new CliError("usage: crew notify <agent> [--from <name>] [--re <id>] <text>|-");
      return post("/api/notify", { agent, from: flag(parsed, "from") ?? "", re: flag(parsed, "re") ?? "", text: await textArg(words, "message") }, {});
    }
    case "devices":
      if (rest.length > 0) throw new CliError("usage: crew devices");
      return post("/api/devices", {}, {});
    case "push-test": {
      const card = rest.includes("--card");
      const text = rest.filter((word) => word !== "--card").join(" ").trim();
      return post("/api/push-test", card ? { text, card: true } : { text }, {});
    }
    case "push-log": {
      const count = rest[0];
      if (rest.length > 1 || (count !== undefined && !/^[1-9]\d{0,5}$/.test(count))) throw new CliError("usage: crew push-log [N]");
      return post("/api/push-log", count === undefined ? {} : { limit: Number(count) }, {});
    }
    case "diag": {
      const usage = "usage: crew diag [N] [--call <callId>|--agent <id>]";
      const parsed = parse(rest, ["call", "agent"]);
      const count = parsed.positional[0];
      if (parsed.positional.length > 1 || (count !== undefined && !/^[1-9]\d{0,5}$/.test(count))) throw new CliError(usage);
      if ([...parsed.flags.keys()].some((name) => name !== "call" && name !== "agent")) throw new CliError(usage);
      return post("/api/diag", { ...(count === undefined ? {} : { limit: Number(count) }), callId: flag(parsed, "call") ?? null, agentId: flag(parsed, "agent") ?? null }, {});
    }
    case "app-log": {
      const usage = "usage: crew app-log [N] [--since <when>] [--until <when>] [--mac|--iphone] [--launch <id>]";
      const parsed = parse(rest, ["since", "until", "launch"]);
      const count = parsed.positional[0];
      if (parsed.positional.length > 1 || (count !== undefined && !/^[1-9]\d{0,5}$/.test(count))) throw new CliError(usage);
      if ([...parsed.flags.entries()].some(([name, value]) => (name === "mac" || name === "iphone" ? value !== true : !["since", "until", "launch"].includes(name)))) throw new CliError(usage);
      const mac = parsed.flags.has("mac");
      const iphone = parsed.flags.has("iphone");
      if (mac && iphone) throw new CliError(usage);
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
      const parsed = parse(rest, ["answer"]);
      const questionId = parsed.positional[0];
      if (!questionId || !/^q\d+$/.test(questionId)) throw new CliError("usage: crew close <qid> --answer <text>");
      return call("close", { questionId, answer: requireFlag(parsed, "answer") });
    }
    case "recall": {
      const parsed = parse(rest, ["messages"]);
      const topic = parsed.positional[0];
      if (!topic) throw new CliError("usage: crew recall <slug> [--messages N]");
      const count = flag(parsed, "messages");
      return call("recall", { topic, messages: count ? Number(count) : 12 });
    }
    case "call":
      return call("call", { reason: requireFlag(parse(rest, ["reason"]), "reason") });
    case "model": {
      const model = rest[0];
      if (model !== "opus" && model !== "fable") throw new CliError("usage: crew model opus|fable");
      return call("model", { model });
    }
    case "reset":
      return call("reset", { reason: requireFlag(parse(rest, ["reason"]), "reason") });
    case "status":
      return call("status", {});
    case "sub":
      return sub(rest);
    case "bg": {
      let words = rest;
      let model: string | null = null;
      let instance: string | null = null;
      for (;;) {
        const name = words[0] === "--model" || words[0]?.startsWith("--model=") ? "model" : words[0] === "--instance" || words[0]?.startsWith("--instance=") ? "instance" : null;
        if (!name) break;
        const value = words[0]!.includes("=") ? words[0]!.slice(words[0]!.indexOf("=") + 1) : (words[1] ?? "");
        words = words.slice(words[0]!.includes("=") ? 1 : 2);
        if (name === "model") model = value;
        else instance = value;
      }
      if (model !== null && !["sonnet", "haiku", "opus", "fable"].includes(model)) throw new CliError("--model must be sonnet, haiku, opus or fable");
      if (instance !== null && !instance.trim()) throw new CliError("--instance needs a T3 provider instance (crew sub instance lists them)");
      const text = words.length === 0 ? await readStdin("job text") : await textArg(words, "job text");
      if (!text.trim()) throw new CliError('usage: crew bg [--model sonnet|haiku|opus|fable] [--instance <name>] "<what to do>" (or the text on stdin)');
      return call("bg", { text, ...(model ? { model } : {}), ...(instance ? { instance } : {}) });
    }
    case "tell": {
      const parsed = parse(rest, ["task"]);
      const [agent, ...words] = parsed.positional;
      const usage = "usage: crew tell <agent> [--task <slug>] <text>|- (or the text on stdin)";
      if (!agent) throw new CliError(usage);
      const text = words.length === 0 ? await readStdin("message") : await textArg(words, "message");
      if (!text.trim()) throw new CliError(usage);
      return call("tell", { agent, task: flag(parsed, "task") ?? null, text });
    }
    case "reply": {
      const parsed = parse(rest, ["task"]);
      const [id, ...words] = parsed.positional;
      const usage = "usage: crew reply <t-id> [--task <slug>] <text>|- (or the text on stdin)";
      if (!id) throw new CliError(usage);
      const text = words.length === 0 ? await readStdin("message") : await textArg(words, "message");
      if (!text.trim()) throw new CliError(usage);
      return call("reply", { id, task: flag(parsed, "task") ?? null, text });
    }
    case "agent": {
      const usage = 'usage: crew agent create --name <id> --project <path> [--title "<display name>"] [--thread <T3 thread id or link>] [--description "<one line>"] [--model opus|fable] [--brief]';
      const valued = ["name", "title", "project", "thread", "description", "model"];
      const parsed = parse(rest.slice(1), valued);
      if (rest[0] !== "create" || parsed.positional.length > 0) throw new CliError(usage);
      if ([...parsed.flags.entries()].some(([name, value]) => (name === "brief" ? value !== true : !valued.includes(name) || typeof value !== "string"))) throw new CliError(usage);
      if (!flag(parsed, "name")?.trim() || !flag(parsed, "project")?.trim()) throw new CliError(usage);
      const model = flag(parsed, "model");
      if (model !== undefined && model !== "opus" && model !== "fable") throw new CliError("--model must be opus or fable");
      let brief: string | null = null;
      if (parsed.flags.has("brief")) {
        brief = await readStdin("brief");
        if (!brief.trim()) throw new CliError("the brief on stdin is empty");
      }
      const project = flag(parsed, "project")!.trim();
      return call("agent/create", { name: flag(parsed, "name"), title: flag(parsed, "title") ?? null, project: project.startsWith("~") || isAbsolute(project) ? project : resolve(project), thread: flag(parsed, "thread") ?? null, description: flag(parsed, "description") ?? null, model: model ?? null, brief });
    }
    case "remember": {
      const parsed = parse(rest, ["words", "replace"]);
      if (parsed.flags.has("rule") === parsed.flags.has("fact") || parsed.positional.length === 0) throw new CliError('usage: crew remember --rule|--fact [--words "<his words>"] [--replace "<line>"] <text>|-');
      return call("memory/remember", { rule: parsed.flags.has("rule"), text: await textArg(parsed.positional, "text"), words: flag(parsed, "words") ?? null, replace: flag(parsed, "replace") ?? null });
    }
    case "note": {
      const parsed = parse(rest, ["words", "replace"]);
      const kinds = ["state", "decision", "fact"].filter((name) => parsed.flags.has(name));
      const [slug, ...words] = parsed.positional;
      if (kinds.length !== 1 || !slug || words.length === 0) throw new CliError('usage: crew note <slug> --state|--decision|--fact [--words "<his words>"] [--replace "<line>"] <text>|-');
      return call("memory/note", { slug, kind: kinds[0], text: await textArg(words, "text"), words: flag(parsed, "words") ?? null, replace: flag(parsed, "replace") ?? null });
    }
    case "forget": {
      const parsed = parse(rest, ["words"]);
      if (parsed.positional.length === 0) throw new CliError('usage: crew forget [--words "<his words>"] "<line>"');
      return call("memory/forget", { line: await textArg(parsed.positional, "line"), words: flag(parsed, "words") ?? null });
    }
    case "task": {
      const [action, slug, ...words] = rest;
      if (action === "close" && slug && words.length > 0) return call("task/close", { slug, text: await textArg(words, "text") });
      if (action === "trim" && slug && words.length === 0) return call("task/trim", { slug });
      throw new CliError("usage: crew task close <slug> <line for the log>|- or crew task trim <slug>");
    }
    case "agenda":
      return agenda(rest);
    case "todo":
      return todo(rest);
    case "later":
      return later(rest);
    case "watch":
      return watch(rest);
    case "sleep": {
      const mode = rest[0];
      if (rest.length !== 1 || (mode !== "on" && mode !== "off")) throw new CliError("usage: crew sleep on|off");
      return call("sleep", { on: mode === "on" });
    }
    default:
      throw new CliError(`unknown command ${command} (crew --help)`);
  }
}

async function agenda(args: string[]): Promise<string> {
  const [action, ...rest] = args;
  switch (action) {
    case "add": {
      const parsed = parse(rest, ["task"]);
      if (parsed.positional.length === 0) throw new CliError("usage: crew agenda add [--task <slug>] <text>|-");
      return call("agenda/add", { text: await textArg(parsed.positional, "text"), task: flag(parsed, "task") ?? null });
    }
    case "done":
      if (rest.length === 0) throw new CliError("usage: crew agenda done <id> [<id>…]");
      return call("agenda/done", { ids: rest });
    case "list":
      return call("agenda/list", {});
    default:
      throw new CliError("usage: crew agenda add|done|list (crew --help)");
  }
}

async function todo(args: string[]): Promise<string> {
  const [action, ...rest] = args;
  switch (action) {
    case "add":
      if (rest.length === 0) throw new CliError("usage: crew todo add <title>|-");
      return call("todo/add", { title: await textArg(rest, "title") });
    case "done":
    case "undone":
    case "remove":
      if (rest.length === 0) throw new CliError(`usage: crew todo ${action} <id> [<id>…]`);
      return call(`todo/${action}`, { ids: rest });
    case "rename": {
      const [id, ...words] = rest;
      if (!id || words.length === 0) throw new CliError("usage: crew todo rename <id> <title>|-");
      return call("todo/rename", { id, title: await textArg(words, "title") });
    }
    case "list":
      if (rest.length > 0) throw new CliError("usage: crew todo list");
      return call("todo/list", {});
    default:
      throw new CliError("usage: crew todo add|done|undone|rename|remove|list (crew --help)");
  }
}

async function cancel(args: string[], command: string): Promise<string> {
  if (args.length === 0) throw new CliError(`usage: crew ${command} cancel <id> [<id>…] (r12 for a reminder, w3 for a watcher)`);
  return call("schedule/cancel", { ids: args });
}

async function later(args: string[]): Promise<string> {
  const [first, ...rest] = args;
  if (first === "list") {
    if (rest.length > 0) throw new CliError("usage: crew later list");
    return call("later/list", {});
  }
  if (first === "cancel") return cancel(rest, "later");
  const parsed = parse(args, ["at", "every", "until", "task"]);
  const usage = "usage: crew later --at <when> | --every <rule> [--until <when>] [--task <slug>] <text>|-";
  if ([...parsed.flags.keys()].some((name) => !["at", "every", "until", "task"].includes(name))) throw new CliError(usage);
  const at = flag(parsed, "at");
  const every = flag(parsed, "every");
  if (!at === !every) throw new CliError(usage);
  if (parsed.positional.length === 0) throw new CliError(usage);
  return call("later/add", { at: at ?? null, every: every ?? null, until: flag(parsed, "until") ?? null, task: flag(parsed, "task") ?? null, text: await textArg(parsed.positional, "text") });
}

async function watch(args: string[]): Promise<string> {
  const [first, ...rest] = args;
  if (first === "list") {
    if (rest.length > 0) throw new CliError("usage: crew watch list");
    return call("watch/list", {});
  }
  if (first === "cancel") return cancel(rest, "watch");
  const parsed = parse(args, ["check", "every", "for", "task"]);
  const usage = "usage: crew watch --check <command> [--every 5m] [--for 7d] [--task <slug>] <text>|-";
  if ([...parsed.flags.keys()].some((name) => !["check", "every", "for", "task"].includes(name))) throw new CliError(usage);
  const check = flag(parsed, "check");
  if (!check || !check.trim() || parsed.positional.length === 0) throw new CliError(usage);
  return call("watch/add", { check, every: flag(parsed, "every") ?? null, for: flag(parsed, "for") ?? null, task: flag(parsed, "task") ?? null, text: await textArg(parsed.positional, "text") });
}

async function sub(args: string[]): Promise<string> {
  const [action, ...rest] = args;
  switch (action) {
    case "start": {
      const parsed = parse(rest, ["title", "model", "base", "task", "instance"]);
      const title = requireFlag(parsed, "title");
      const model = flag(parsed, "model");
      if (model && model !== "opus" && model !== "fable") throw new CliError("--model must be opus or fable");
      const instance = flag(parsed, "instance");
      if (instance !== undefined && !instance.trim()) throw new CliError("--instance needs a T3 provider instance (crew sub instance lists them)");
      const brief = await readStdin("brief");
      if (!brief.trim()) throw new CliError("the brief on stdin is empty");
      return call("sub/start", { title, model: model ?? null, noWorktree: parsed.flags.has("no-worktree"), base: flag(parsed, "base") ?? null, task: flag(parsed, "task") ?? null, brief, ...(instance ? { instance } : {}) });
    }
    case "instance": {
      const parsed = parse(rest, []);
      const usage = "usage: crew sub instance [<name>|--reset]";
      if ([...parsed.flags.keys()].some((name) => name !== "reset") || parsed.positional.length > 1) throw new CliError(usage);
      if (parsed.flags.has("reset")) {
        if (parsed.positional.length > 0) throw new CliError(usage);
        return call("sub/instance", { reset: true });
      }
      return call("sub/instance", parsed.positional[0] ? { instance: parsed.positional[0] } : {});
    }
    case "switch": {
      const [id, instance, ...extra] = rest;
      if (!id || !instance || extra.length > 0 || id.startsWith("--") || instance.startsWith("--")) throw new CliError("usage: crew sub switch <id> <instance>");
      return call("sub/switch", { id, instance });
    }
    case "send": {
      const args = [...rest];
      let force = false;
      if (args[0] === "--force") {
        force = true;
        args.shift();
      } else if (args[1] === "--force") {
        force = true;
        args.splice(1, 1);
      }
      const [id, ...text] = args;
      if (!id) throw new CliError("usage: crew sub send [--force] <id> <text>|-");
      return call("sub/send", { id, text: await textArg(text, "message"), ...(force ? { force: true } : {}) });
    }
    case "list":
      return call("sub/list", {});
    case "show": {
      const parsed = parse(rest, ["messages"]);
      const id = parsed.positional[0];
      if (!id) throw new CliError("usage: crew sub show <id> [--messages N]");
      const count = flag(parsed, "messages");
      return call("sub/show", { id, messages: count ? Number(count) : 6 });
    }
    case "link": {
      const parsed = parse(rest, ["task", "title"]);
      const thread = parsed.positional[0];
      if (!thread) throw new CliError("usage: crew sub link <thread id or T3 link> [--task <slug>] [--title <t>]");
      return call("sub/link", { thread, task: flag(parsed, "task") ?? null, title: flag(parsed, "title") ?? null });
    }
    case "park": {
      const parsed = parse(rest, ["reason"]);
      const usage = "usage: crew sub park <id> [--reason <text>]";
      const id = parsed.positional[0];
      if (!id || parsed.positional.length > 1 || [...parsed.flags.keys()].some((name) => name !== "reason")) throw new CliError(usage);
      const reason = flag(parsed, "reason");
      if (reason !== undefined && !reason.trim()) throw new CliError(usage);
      return call("sub/park", { id, ...(reason ? { reason } : {}) });
    }
    case "done":
    case "stop": {
      const id = rest[0];
      if (!id) throw new CliError(`usage: crew sub ${action} <id>`);
      return call(`sub/${action}`, { id });
    }
    default:
      throw new CliError("usage: crew sub start|send|list|show|link|park|done|stop|instance|switch (crew --help)");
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
