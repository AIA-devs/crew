export class CliError extends Error {}

export type Command = {
  names: string[];
  help: string;
  values?: string[];
  switches?: string[];
  optionsBefore?: number;
  text?: true;
  outside?: true;
};

export type Parsed = { positional: string[]; flags: Map<string, string | true> };

export const commandTable = (owner: string): Command[] => [
  {
    names: ["say"],
    text: true,
    help: `  crew say <text>|-                       post a message to ${owner} right now (mid-turn)`,
  },
  {
    names: ["original"],
    text: true,
    help: `  crew original <prompt>|-               send the requested prompt to this voice chat's original T3 thread`,
  },
  {
    names: ["ask"],
    help: `  crew ask                                post a question card (JSON on stdin), prints its id:
                                          {"task", "context", "question", "options": [..], "recommendation",
                                          "ifNoAnswer", "urgent": false}`,
  },
  {
    names: ["close"],
    values: ["answer"],
    help: `  crew close <qid> --answer <text>        close a card ${owner} answered in conversation`,
  },
  {
    names: ["call"],
    values: ["reason"],
    help: `  crew call --reason <text>               ring ${owner} (blocked or urgent only), prints the call id`,
  },
  {
    names: ["sub start"],
    values: ["title", "task", "model", "base", "instance"],
    switches: ["no-worktree"],
    help: `  crew sub start --title <t> --task <slug> [--model opus|fable] [--no-worktree] [--base <ref>] [--instance <name>]
                                          start a sub-agent (brief on stdin); prints <id> starting at once;
                                          the id works in every sub command, and a failed start comes back
                                          as a [Sub-agent …] event; --instance picks the T3 provider instance
                                          (a Claude subscription) for this one`,
  },
  {
    names: ["bg"],
    values: ["model", "instance"],
    optionsBefore: 1,
    text: true,
    help: `  crew bg [--model sonnet|haiku|opus|fable] [--instance <name>] <text>|-
                                          quick background job (look-up, simple command) on a fast model: a
                                          sub-agent in the project folder, prints <id> starting «title»; its
                                          result comes back as an event, then Crew marks it done and archives it`,
  },
  {
    names: ["sub instance"],
    switches: ["reset"],
    help: `  crew sub instance [<name> [<next>…]|--reset]
                                          the T3 provider instance your new sub-agents and bg jobs start on:
                                          without arguments it and every Claude instance with its usage left;
                                          <name> makes it your default; with <next> it is a chain: at the usage
                                          limit of one Crew goes on with the next that has room; --reset goes
                                          back to the configured one`,
  },
  {
    names: ["sub switch"],
    help: `  crew sub switch <id> <instance>         move a sub-agent to another instance between turns (its brief and
                                          state go along); one paused by a usage limit continues there at once`,
  },
  {
    names: ["sub send"],
    switches: ["force"],
    optionsBefore: 2,
    text: true,
    help: `  crew sub send [--force] <id> <text>|-   message a sub-agent: into its running turn at once, or a new turn
                                          when it is idle (held until its thread has started, or until a
                                          T3 prompt its turn waits on is answered); refused
                                          when its context is over 400k tokens: start a fresh one, or
                                          --force for an answer or correction of its current work`,
  },
  {
    names: ["sub list"],
    help: `  crew sub list                           your sub-agents: id, state, run status, last activity, title`,
  },
  {
    names: ["sub show"],
    values: ["messages"],
    help: `  crew sub show <id> [--messages N]       a sub-agent's latest messages (default 6)`,
  },
  {
    names: ["sub done", "sub stop"],
    switches: ["unmerged"],
    help: `  crew sub done <id> | crew sub stop <id> mark a sub-agent done or stopped; Crew removes its worktree when
                                          that is clean and merged, else says what it kept and why, and
                                          says what becomes of its temporary folder; --unmerged removes a
                                          clean worktree whose commits are not in the base once ${owner}
                                          has agreed to leave them out; the branch stays`,
  },
  {
    names: ["sub park"],
    values: ["reason"],
    help: `  crew sub park <id> [--reason <text>]    a sub-agent that idles by design until events reach it (a lead
                                          waiting for its pipeline): the watchdog stops reporting it idle
                                          until its next report; stuck or failed runs are still reported`,
  },
  {
    names: ["sub link"],
    values: ["task", "title"],
    help: `  crew sub link <thread id or T3 link> [--task <slug>] [--title <t>]
                                          follow a thread started outside Crew: listed as linked, its turn
                                          ends come back as [Linked thread …] events; Crew never writes to it`,
  },
  {
    names: ["tell"],
    values: ["task"],
    text: true,
    help: `  crew tell <agent> [--task <slug>] <text>|-
                                          a message to another super agent (its id or name; the text may come
                                          on stdin), prints the conversation id (t7); its answer comes back as
                                          an [Agent …] message`,
  },
  {
    names: ["reply"],
    values: ["task"],
    text: true,
    help: `  crew reply <t-id> [--task <slug>] <text>|-
                                          answer in that conversation; at most 12 messages per conversation,
                                          20 per hour from you`,
  },
  {
    names: ["draw"],
    values: ["on", "say", "as", "erase", "focus", "title"],
    switches: ["new", "clear", "close"],
    help: `  crew draw [--new [title]|--on <share>] [--as id] [--say sentence] <svg>|-
  crew draw [--new [title]|--on <share>] [--as id] [--say sentence] use <key> [params JSON|-]
  crew draw --on <share> --focus <id|off> | --erase <ids> | --clear | --title <title> | --close
  crew draw list [query] | save <generic geometry JSON|-> | pull <Server>
  crew draw --new "Uploads" --as route use flow '{"items":["Browser",{"label":"API","kind":"service","inside":["Check","Save"]}],"labels":["Send"]}'
  crew draw --on <share> --as route use grid '{"nodes":{"4":"Browser","5":"API","6":"Storage","8":"Queue","9":"Worker"},"links":[[4,5,"Send"],[5,6,"Save"],[5,8],[8,9,"Run"]],"at":5}'
  crew draw --new use strip '{"items":[2,4,8],"at":1}'
  crew draw --new use table '{"head":["Item","Qty"],"rows":[["Pen",2]]}'`,
  },
  {
    names: ["demo"],
    values: ["on", "say"],
    help: `  crew demo list | start <test app>      start returns --on <share> for subsequent commands
  crew demo --on <share> inspect | click <label> | fill <label> <test value>
  crew demo --on <share> scroll up|down | back | forward | reload | pause | resume | stop`,
  },
  {
    names: ["meeting invite"],
    help: `  crew meeting invite <Server/agent|agent>`,
  },
  {
    names: ["meeting assign"],
    help: `  crew meeting assign <Server/agent|agent> <task-id> <explicit assignment>|-`,
  },
  {
    names: ["transfer"],
    values: ["note", "thread"],
    help: `  crew transfer <agent>|back [--note <text>]
                                          in a live call: hand it to another super agent of this server, or back
                                          to who handed it to you; --note is only for a legacy transfer
  crew transfer --thread <id> [--note <text>]
                                          …to the voice chat of a T3 thread (a sub-agent id, a thread id or a
                                          T3 link); Crew makes one when there is none
  crew transfer <Server>[/<agent>] [--note <text>]
                                          …to an agent on another Crew server (its front agent when none is named)`,
  },
  {
    names: ["directory"],
    help: `  crew directory [<Server>]               every Crew server with its agents, status and area; with a server
                                          named, also each agent's sub-agents`,
  },
  {
    names: ["project"],
    values: ["on", "title", "about"],
    switches: ["all"],
    help: `  crew project create <id> [--title <name>] [--about <one line>] [--on <Server>]
                                          front agent only, when ${owner} asks for a project: what «New agent»
                                          does, in CREW_PROJECTS_DIR/<id> of this server or of the one named
  crew project list [--on <Server>] [--all]
                                          each agent with its state (active, archived, removed) and folder;
                                          --all asks every Crew server
  crew project archive|restore|remove <id> [--on <Server>]
                                          front agent only, on ${owner}'s own words naming the project: archive
                                          takes it out of the apps; remove moves an archived one's folder into
                                          CREW_PROJECTS_DIR/.trash, nothing is deleted; restore brings it back`,
  },
  {
    names: ["agent create"],
    values: ["name", "project", "title", "thread", "description", "model"],
    switches: ["brief"],
    help: `  crew agent create --name <id> --project <path> [--title "<display name>"] [--thread <T3 thread id or link>]
                    [--description "<one line>"] [--model opus|fable] [--brief]
                                          a new super agent, only when ${owner} asks for a separate agent: in
                                          your project folder or a folder inside it; --thread makes an existing
                                          thread of yours its conversation (else it starts a fresh one);
                                          --brief reads a first brief from stdin into its memory`,
  },
  {
    names: ["remember"],
    values: ["words", "replace"],
    switches: ["rule", "fact"],
    text: true,
    help: `  crew remember --rule --words "<his words>" [--replace "<line>"] <text>|-
                                          how ${owner} wants things done, for good: into memory.md with his own
                                          words and the date; --replace takes the place of an older line
  crew remember --fact [--words "<his words>"] [--replace "<line>"] <text>|-
                                          a lasting fact of your area, into memory.md`,
  },
  {
    names: ["note"],
    values: ["words", "replace"],
    switches: ["state", "decision", "fact"],
    text: true,
    help: `  crew note <slug> --state|--decision|--fact [--words "<his words>"] [--replace "<line>"] <text>|-
                                          into tasks/<slug>.md, in the right place with the date; --state takes
                                          the place of the whole State, and the one before it is kept in
                                          closed/earlier/; the file is made when it is missing.
                                          remember and note answer with lines of similar wording`,
  },
  {
    names: ["forget"],
    values: ["words"],
    text: true,
    help: `  crew forget [--words "<his words>"] "<line>"
                                          he wants it forgotten: takes the line out of your memory for good`,
  },
  {
    names: ["task close"],
    text: true,
    help: `  crew task close <slug> <text>|-         the task is finished: its file goes to closed/, <text> into log.md`,
  },
  {
    names: ["task trim"],
    help: `  crew task trim <slug>                   moves the oldest lines of a task file over its budget to closed/`,
  },
  {
    names: ["agenda add"],
    values: ["task"],
    text: true,
    help: `  crew agenda add [--task <slug>] <text>|-
                                          put something ready on your list to discuss with ${owner}; prints its id`,
  },
  {
    names: ["agenda done"],
    help: `  crew agenda done <id> [<id>…]           take items off the list once discussed or no longer needed`,
  },
  {
    names: ["agenda list"],
    help: `  crew agenda list                        your open list to discuss`,
  },
  {
    names: ["todo add"],
    text: true,
    help: `  crew todo add <title>|-                 ${owner}'s own to-do list (the Tasks tab of his apps), changed only when
                                          he asks: add a task, a short title in his words; prints its id (t12)`,
  },
  {
    names: ["todo done"],
    help: `  crew todo done <id> [<id>…]             tick tasks off his list`,
  },
  {
    names: ["todo undone"],
    help: `  crew todo undone <id> [<id>…]           open ticked tasks again`,
  },
  {
    names: ["todo rename"],
    text: true,
    help: `  crew todo rename <id> <title>|-         change a task's title`,
  },
  {
    names: ["todo remove"],
    help: `  crew todo remove <id> [<id>…]           delete tasks from his list`,
  },
  {
    names: ["todo list"],
    help: `  crew todo list                          his list: open tasks, then the 20 most recently done, with their ids`,
  },
  {
    names: ["later"],
    values: ["at", "every", "until", "task"],
    text: true,
    help: `  crew later --at <when> [--task <slug>] <text>|-
                                          wake me once at a time in your time zone ("thu 10:00", "18:00",
                                          "2026-12-04 10:00", "tomorrow 09:30", "+2h"); prints its id (r12)
  crew later --every <rule> [--until <when>] [--task <slug>] <text>|-
                                          wake me repeatedly ("mon 10:00", "mon,thu 09:30", "weekdays 09:00",
                                          "daily 09:00", or every "2h", at least 15m)`,
  },
  {
    names: ["later list"],
    help: `  crew later list                         your reminders`,
  },
  {
    names: ["watch"],
    values: ["check", "every", "for", "task"],
    text: true,
    help: `  crew watch --check <command> [--every 5m] [--for 7d] [--task <slug>] <text>|-
                                          Crew runs the command every few minutes in your project folder
                                          (exit 0 = it happened, 1 = not yet, else a failed check) and wakes
                                          you when it exits 0, or when --for runs out; prints its id (w3)`,
  },
  {
    names: ["watch list"],
    help: `  crew watch list                         your watchers with their checks`,
  },
  {
    names: ["later cancel", "watch cancel"],
    help: `  crew later cancel <id> [<id>…]          cancel reminders (r12) or watchers (w3); crew watch cancel too`,
  },
  {
    names: ["sleep"],
    help: `  crew sleep on|off                       ${owner}'s sleep mode: alerts arrive quietly, only a call rings`,
  },
  {
    names: ["recall"],
    values: ["messages"],
    help: `  crew recall <slug> [--messages N]       the last chat messages filed under a topic, word for word`,
  },
  {
    names: ["model"],
    help: `  crew model                              show your thread model, next model and choices
  crew model <choice>                     use an exact listed ID for the next turn if the owner allows it
  crew model opus|fable                   Claude shortcuts when listed`,
  },
  {
    names: ["voice"],
    help: `  crew voice                              show your voice and available voice IDs
  crew voice <id>                         set your voice for new speech if the owner allows it`,
  },
  {
    names: ["reset"],
    values: ["reason"],
    help: `  crew reset --reason <text>              drop a context that has gone wrong, after this turn`,
  },
  {
    names: ["status"],
    help: `  crew status                             open questions, sub-agents, lists, context size, model`,
  },
  {
    names: ["notify"],
    values: ["sub", "from", "re"],
    text: true,
    outside: true,
    help: `  crew notify <agent> [--sub <id>] [--from <name>] [--re <id>] <text>|-
                                          from any local tool: hand a message to a super agent as an event;
                                          --sub: to that sub-agent of it, and to the super agent only when the
                                          sub-agent cannot take it; prints where it went, fails (exit 1) only
                                          when nothing was sent`,
  },
  {
    names: ["devices"],
    outside: true,
    help: `  crew devices                            from any local tool: push state, the registered iPhones and the
                                          connected clients with their presence`,
  },
  {
    names: ["push-test"],
    switches: ["card"],
    outside: true,
    help: `  crew push-test [text]                   from any local tool: a test alert to every iPhone with an APNs token,
                                          one line per device with the APNs status and reason
  crew push-test --card [question]        from any local tool: a test question card on the lock screen of every
                                          iPhone that can show one, ended after 2 minutes; one line per device`,
  },
  {
    names: ["push-log"],
    outside: true,
    help: `  crew push-log [N]                       from any local tool: the last N (default 20) push, push-suppressed,
                                          push-skipped, push-config and client-diag events, one line each`,
  },
  {
    names: ["diag"],
    values: ["call", "agent"],
    outside: true,
    help: `  crew diag [N] [--call <callId>|--agent <id>]
                                          from any local tool: the last N (default 40) call-diag, client-diag,
                                          call-turn and call-say events, one line each, for one call or agent if given`,
  },
  {
    names: ["app-log"],
    values: ["since", "until", "launch"],
    switches: ["mac", "iphone"],
    outside: true,
    help: `  crew app-log [N] [--since <when>] [--until <when>] [--mac|--iphone] [--launch <id>]
                                          from any local tool: app diagnostics of the Mac and iPhone apps
                                          (window, hangs, crashes) for a time window, oldest first, the last N
                                          (default 200); <when>: 90s, 30m, 2h or 3d ago, the last 14:05[:30],
                                          2026-12-04 14:05[:30] in Crew's time zone, or ISO with Z or an offset`,
  },
];

const under = (command: Command, name: string) => command.names.some((own) => own === name || own.startsWith(`${name} `));

const asksForHelp = (arg: string) => arg === "--help" || arg === "-h";

function fullHelp(table: Command[]): string {
  const part = (outside: boolean) => table.filter((command) => Boolean(command.outside) === outside).map((command) => command.help);
  return [
    "crew: talk to Crew from a super agent thread",
    "",
    ...part(false),
    "",
    ...part(true),
    "",
    "crew <command> --help prints the help of that command and does nothing else;",
    "a text that begins with -- goes in on stdin (-)",
  ].join("\n");
}

const commandHelp = (table: Command[], name: string): string =>
  table
    .filter((command) => under(command, name))
    .map((command) => command.help)
    .join("\n");

function findCommand(table: Command[], argv: string[]): { name: string; command: Command | null; args: string[] } | null {
  const [first = "", second = ""] = argv;
  const pair = `${first} ${second}`;
  const long = table.find((command) => command.names.includes(pair));
  if (long) return { name: pair, command: long, args: argv.slice(2) };
  const short = table.find((command) => command.names.includes(first));
  if (short || table.some((command) => under(command, first))) return { name: first, command: short ?? null, args: argv.slice(1) };
  return null;
}

const actionsOf = (table: Command[], group: string): string[] => table.flatMap((command) => command.names).flatMap((name) => (name.startsWith(`${group} `) ? [name.slice(group.length + 1)] : []));

function parse(args: string[], name: string, command: Command): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if ((name === "draw" || name === "demo") && arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const option = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    const valued = command.values?.includes(option) ?? false;
    if ((name === "draw" || name === "demo") && flags.has(option)) throw new CliError(`Duplicate option --${option}`);
    if (!valued && !command.switches?.includes(option)) {
      const stdin = command.text ? "; a text that begins with -- goes in on stdin (-)" : "";
      throw new CliError(`unknown option ${arg.split(/[\s=]/, 1)[0]} (crew ${name} --help)${stdin}`);
    }
    if (command.optionsBefore !== undefined && positional.length >= command.optionsBefore) throw new CliError(`--${option} goes before the text; if it is part of the text, quote the text or send it on stdin (-)`);
    if (!valued) {
      if (eq > 0) throw new CliError(`--${option} takes no value`);
      flags.set(option, true);
    } else if (eq > 0) flags.set(option, arg.slice(eq + 1));
    else {
      const value = args[i + 1];
      if (value === undefined) throw new CliError(`--${option} needs a value`);
      if (value.startsWith("--")) throw new CliError(`--${option} needs a value; one that begins with -- is written --${option}=<value>`);
      flags.set(option, value);
      i += 1;
    }
  }
  return { positional, flags };
}

export function readCommand(table: Command[], argv: string[]): { help: string } | { command: string; parsed: Parsed } {
  const words = argv[0] === "help" ? [...argv.slice(1), "--help"] : argv;
  if (words.length === 0 || asksForHelp(words[0]!)) return { help: fullHelp(table) };
  const found = findCommand(table, words);
  if (!found) throw new CliError(`unknown command ${words[0]} (crew --help)`);
  if (words.some(asksForHelp)) return { help: commandHelp(table, found.name) };
  if (!found.command) throw new CliError(`usage: crew ${found.name} ${actionsOf(table, found.name).join("|")} (crew ${found.name} --help)`);
  return { command: found.name, parsed: parse(found.args, found.name, found.command) };
}
