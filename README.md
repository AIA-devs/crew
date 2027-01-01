# Crew

Crew is a messenger for your super agents: one chat per area of your life or work (a project, a job, a planning folder), with text, voice messages and live voice calls, in a web app, an iPhone app and a Mac app. Each super agent is a long-lived thread in [T3 Code](https://t3.codes) on your own server. It keeps its memory in files, starts sub-agents in T3 for the real work, and tells you only what needs you.

This guide installs Crew for one person on their own Linux server. It is written so that a coding agent on that server can follow it step by step. Every value that belongs to one person (their name, server, agents, keys) lives in that person's settings folder, `~/.config/crew/`, never in the code.

The technical contract is `docs/ARCHITECTURE.md`; the product intent is `SPEC.md`.

## What you need

- A Linux server that runs all the time (tested on Ubuntu 24.04, 4 CPUs, 16 GB). One Linux user runs both T3 Code and Crew.
- Node.js 22.18 or newer (`node --version`), git.
- T3 Code installed for that user and running as its background service (`t3 up`), with Claude signed in. Crew reads T3's database (`~/.t3/userdata/statev2.sqlite`, read-only) and drives T3 through its `t3` command.
- Tailscale on the server and on every device you use Crew from, with MagicDNS and HTTPS certificates turned on for the tailnet (Tailscale admin console → DNS). Crew has no login of its own: Tailscale is the lock.
- For voice messages, calls and recordings you send into a chat: an ElevenLabs API key with text-to-speech and speech-to-text. Text chat works without it. A recording you attach (an audio file up to 500 MB, such as an iPhone Voice Memo) is transcribed for the agent; that costs about 2 200 ElevenLabs credits per hour of audio.
- Optional: ffmpeg (`sudo apt install ffmpeg`, with `ffprobe`). With it a video you attach gets a poster in the chat, a sheet of frames and a transcript of its sound for the agent (the transcript needs the ElevenLabs key too). Without it videos still play and reach the agent by their path.
- Optional: the GitHub CLI `gh`, logged in (`gh auth login`) as you. Then your own open pull requests (also those your agents open with your account) join the list on the "Tasks" tab; bots' and other people's do not. Without it the list simply has none.
- For the iPhone app: an invitation to the TestFlight build (or your own Apple developer account to build it yourself, see "iPhone app").

### Optional live demos

Drawings work without a browser on the server. To let a bird demonstrate a running test app, keep the Playwright development dependency from `npm ci`, install its Chromium with `npx playwright install chromium`, and set `CREW_DEMO_APPS` in the Crew environment. For example, `CREW_DEMO_APPS='{"alpha":{"projects":4972}}'` lets Alpha demonstrate the test app at `http://127.0.0.1:4972`. The app and its API must share the same origin. Give each bird a separate disposable test backend with only synthetic data and external effects disabled. Crew isolates the browser session. The operator owns the test app's database and integrations. The empty default allows no demos.

During a meeting, ask the bird to demonstrate the app. Click or tap the live picture to take over its browser. Your first tap acts on the app. Drag vertically, scroll with a wheel or use Back and Forward to explore. On the web, focus the picture and use arrows to aim, Shift for fine movement, Enter to click and Page Up or Page Down to scroll. On a narrow web screen, use Zoom in and drag to pan, then Fit demo to see the full page. Select a test field, enter synthetic text in Crew and choose Apply to replace its contents. Use the app’s own Save button to persist the change. Never enter private data or credentials. Ask questions as you go. The presenting bird can see visible labels and your last selection. Choose Give back when you want the bird to continue from your current screen. A speaker switch leaves the old picture frozen.

## 1. Get the code and build the web app

```sh
git clone <this repository> ~/projects/crew
cd ~/projects/crew
npm ci
npm run build
```

`npm run build` writes the web app to `web/dist`; the server serves it. Run it again after every update.

## 2. Settings: `~/.config/crew/crew.env`

```sh
mkdir -p ~/.config/crew/keys
chmod 700 ~/.config/crew ~/.config/crew/keys
cp config/crew.env.example ~/.config/crew/crew.env
```

Edit `~/.config/crew/crew.env`. The server and the `crew` command read it at start; a variable already set in the process environment wins over the file. The settings you will want:

| Variable | Meaning | Default |
|---|---|---|
| `CREW_OWNER_NAME` | Your name. Agents see it in every message header (`[Alex · text · …]`) and in their rules. | `Owner` |
| `CREW_TZ` | Your time zone for the time stamps agents see, e.g. `Europe/Berlin`. | `UTC` |
| `CREW_HOST` | Address the server listens on. Keep `127.0.0.1` and reach Crew through `tailscale serve` (step 7). `0.0.0.0` only behind a firewall that lets in nothing but Tailscale. | `0.0.0.0` |
| `CREW_PORT` | HTTP port. Check it is free: `ss -ltnp`. | `4830` |
| `CREW_HOME` | Crew's data: the chat database, the agents' memory, the agents you create in the apps, the CLI token, the audio cache. Back it up. | `~/crew` |
| `CREW_ALLOWED_ORIGINS` | Comma-separated web addresses allowed to open Crew's WebSocket, e.g. your `https://<server>.<tailnet>.ts.net:8443`. Always allowed: the server's own address in `CREW_ENVIRONMENTS`, this machine's host name with and without its domain, `localhost` and IP addresses. Any other name the WebSocket is reached by (a short MagicDNS name, another proxy name) is refused with 403 until you add that address here, so list every address your phone, Mac and browser use for this server; the start line `crew: ws hosts: …` shows the names it takes. The same names are taken for requests from your other Crew servers. | none |
| `CREW_ENVIRONMENTS` | Your Crew servers, for the switch above the agent list of the web page: comma-separated `Name=address`, e.g. `Work=https://box-a.<tailnet>.ts.net:8443,Home=https://box-b.<tailnet>.ts.net:8443`. Give every server the same list, with the names and addresses your apps use: a server's own entry is a name its WebSocket takes, and servers that name each other differently refuse each other's signed requests. The page marks the one it was loaded from and a click on another opens it. Fewer than two entries: no switch. | none |
| `CREW_ENVIRONMENT` | This server's name in `CREW_ENVIRONMENTS`. Each server needs its own name to join a cross-server meeting. | inferred from a single matching origin |
| `CREW_FRONT_AGENT` | Agent ID of the server orchestrator. Saying “Switch to Work” chooses this bird every time. | the only eligible bird when there is one |
| `CREW_PROJECT_ORCHESTRATORS` | Comma-separated project folder names and agent IDs, such as `Orbit=beta,Mobile=alpha`. Each named bird belongs to that project folder. | single eligible bird per folder |
| `CREW_ADMIN_FROM` | Names from `CREW_ENVIRONMENTS` whose front agent may make, archive and remove projects on this server (`crew project … --on <this server>`). Needs `CREW_PEER_KEY_FILE` on both servers. | nobody |
| `CREW_PEER_KEY_FILE` | The key your Crew servers sign their requests to each other with. Make it once with `mkdir -p ~/.config/crew/keys && openssl rand -base64 32 > ~/.config/crew/keys/peer.key && chmod 600 ~/.config/crew/keys/peer.key` and copy the same file to every server. Without it, project commands for other servers are off. | `~/.config/crew/keys/peer.key` |
| `CREW_AGENTS` | The agents file. | `~/.config/crew/agents.json` |
| `CREW_PROJECTS_DIR` | Where an agent you create in the apps gets its project folder (`<folder>/<agent id>`). | `~/projects` |
| `CREW_GIT_AUTHOR` | `Name <email>` for a new agent's repository: the author of its first commit and the repository's own `user.name` and `user.email`, so its sub-agents commit as you. | none: git's own identity, else your owner name at `crew@localhost` for the first commit only |
| `CREW_FILE_ROOTS` | Comma-separated folders inside which a file path in an agent's message opens in the apps. Keys, tokens, `.env` files, `~/.ssh` and other hidden folders never open; of a project's `.claude` and `.codex` the files in subfolders do, without settings and secrets, and of `~/.claude` only Markdown (`docs/ARCHITECTURE.md`, section 13.5). `off` turns it off. | your home folder, `/tmp`, `CREW_HOME` and every agent's project folder |
| `CREW_WORKSPACE` | Comma-separated folders the file browser of the iPhone and Mac apps shows; it never goes outside them. Keys, `.env` files and hidden folders stay hidden, a project's `.claude` and `.codex` excepted as above (`docs/ARCHITECTURE.md`, section 13.6). `off` turns folders off. | every agent's project folder, `CREW_PROJECTS_DIR`, `worktrees` in `T3_HOME`, `CREW_HOME/agents` and `/tmp` |
| `CREW_PROVIDER` | The T3 provider instance super agents run on (step 4). Empty = T3's default Claude. | empty |
| `CREW_SUB_PROVIDER` | The T3 provider instance sub-agents and `crew bg` jobs run on (step 4), unless the agent names its own (`subProvider`, or `crew sub instance`). Empty = T3's default Claude. | empty |
| `CREW_PROVIDER_FALLBACK`, `CREW_SUB_PROVIDER_FALLBACK` | Where work goes when your Claude subscription's usage limit runs out (step 4): comma-separated T3 instances on other subscriptions, in the order to try, after `CREW_PROVIDER` and `CREW_SUB_PROVIDER`. Crew moves super agents, sub-agents and `crew bg` jobs to the first one with room instead of pausing them, and back once your limit has reset. Empty = no fallback: work pauses until the reset. One agent can have chains of its own instead (`provider` and `subProvider` in its entry, step 4). | empty |
| `CREW_FALLBACK_LEFT` | With a fallback, Crew moves work ahead when a session or weekly limit of the subscription has this many percent or fewer left, so turns do not stop mid-way. | `3` |
| `CREW_LONG_CONTEXT` | Ids of the super agents, separated by commas, whose context may grow past 300,000 tokens while you are in the conversation; it is refreshed once you have been silent for an hour, and in any case 37,000 tokens before Claude Code would compact it: at 330,000 with Claude Code's automatic window, at 500,000 with «Auto-compact after» `570000` on the super agents' provider instance. `CREW_HARD_CAP_TOKENS=330000` keeps it at 330,000 with that window too and leaves the rest as room for calls (section 4 below, the lighter Claude for super agents). | none |
| `CREW_MEMORY_PASS` | After an agent starts a new context, Crew has Claude go over the conversation before it and write into the agent's memory what matters. It runs on your Claude subscription; `0` turns it off. | on |
| `CREW_MEMORY_MODEL`, `CREW_MEMORY_EFFORT` | The model and effort for that. | `claude-opus-5-6`, `high` |
| `CREW_QUIET_HOURS` | Hours without keep-alive traffic, e.g. `23-07`. | none |
| `CREW_ELEVENLABS_KEY_FILE` | File with the ElevenLabs key (or set `ELEVENLABS_API_KEY`). | `~/.config/crew/keys/elevenlabs.key` |
| `CREW_VOICE` | Use `speechify` for spoken replies with ElevenLabs transcription. Use `fake` for offline tests. | `elevenlabs` |
| `CREW_SPEECHIFY_KEY_FILE` | File with the Speechify key (or set `SPEECHIFY_API_KEY`). | `~/.config/crew/keys/speechify.key` |
| `CREW_T3` | `talia` when your threads run in Talia instead of T3 Code (step 4). | empty: T3 Code |
| `T3_HOME` | T3 Code's data folder, or Talia's. | `~/.t3`, with `CREW_T3=talia` `~/.talia` |
| `T3_BIN` | The `t3` binary, or `talia`. | the one of the T3 version that runs, in `~/.t3/runtime/versions`; with `CREW_T3=talia` the installed `~/.local/share/talia-app/talia` |
| `CREW_APNS_KEY_FILE`, `CREW_APNS_KEY_ID`, `CREW_APNS_TEAM_ID` | Push to the iPhone app (step 8). | none: push off |
| `CREW_PR_QUERY` | The GitHub search for the pull requests on the "Tasks" tab, run with your `gh`; `off` turns it off. | `is:pr is:open draft:false archived:false author:@me` |
| `CREW_USAGE` | The small usage indicators: how much of your Claude subscription limit and of your ElevenLabs credits is left, and the last 24 hours. Claude's comes from the Claude Code sign-in of the server's user (`~/.claude/.credentials.json`, or `CLAUDE_CONFIG_DIR`), ElevenLabs' from its key; `off` turns them off. | on |

What `CREW_ADMIN_FROM` and the peer key do not protect against: Crew has no login, so whoever reaches a server's port can write to its agents as you, and every agent of a server runs as the same user, so it can read the key file and name another agent's thread. The front-agent rule and `CREW_ADMIN_FROM` keep honest agents and honest servers apart, and the peer key keeps strangers out of the requests between your servers; neither is a wall against an agent that has been turned or a device inside your network.

Every other setting (models, timings, token limits) is in `docs/ARCHITECTURE.md`, section 3; the defaults are meant to stay.

`~/.config/crew/` is your install: `crew.env`, `agents.json`, your agents' area files and `keys/`. Nothing in it is ever committed.

## 3. Your agents: `~/.config/crew/agents.json`

```sh
cp config/agents.example.json ~/.config/crew/agents.json
cp config/agent.example.md ~/.config/crew/my-project.md
```

One entry per super agent:

```json
[
  { "id": "my-project", "name": "My Project", "projectRoot": "~/projects/my-project", "identity": "my-project.md", "worktrees": true }
]
```

- `id`: lowercase letters, digits and dashes; never change it once the agent has a chat.
- `name`: shown in the apps.
- `projectRoot`: the folder the agent works in. Add each one to T3 once: `t3 project add ~/projects/my-project`.
- `identity`: the agent's area file, relative to `agents.json` (an absolute path works too). It describes the area: what it is, what is binding there, what the agent may do without asking. Start from `config/agent.example.md`; `{{name}}`, `{{owner}}` and `{{projectRoot}}` are filled in by Crew. Its first paragraph after the heading is what your other agents read about this area when they decide whose fault something is (`crew tell`), so say there what the agent owns.
- `worktrees`: `true` when `projectRoot` is a git repository and sub-agents should each work in their own worktree; `false` for a plain folder. When a sub-agent is closed (`crew sub done` or `stop`), Crew removes its worktree if it is clean and merged into its base branch, and keeps it otherwise; with `--unmerged` a clean one goes although it is not merged, and its branch stays.
- Optional: `connectors` (the claude.ai connectors the project keeps, e.g. `["Slack", "Figma"]`; the others are switched off for that folder), `linkLaunched` (follow threads other threads launch in that project), `maintainsCrew` (`true` on at most one agent, when its area is your Crew install itself: your other agents then propose fixes for Crew's faults and annoyances to it with `crew tell`; without one they bring them to you) and `provider` and `subProvider` (the T3 provider instance this agent itself, or its sub-agents and `crew bg` jobs, start on, for example one signed in to another Claude subscription; they win over `CREW_PROVIDER` and `CREW_SUB_PROVIDER`, step 4. Several names, `["claudeWork", "claudeSub"]`, are a chain for this agent alone: Crew uses the first until its usage limit is reached and then goes on with the next). See `docs/ARCHITECTURE.md`, section 3.

Crew reads the file only at start: restart Crew after a change. Without the file Crew refuses to start and says where it looked.

### Agents you create in the apps

You do not have to edit the file for every new agent. "New agent" in the web page, the iPhone app and the Mac app asks for a name, a look (the bird: body, colour, crest), what the agent does and, optionally, its character. Crew then makes `CREW_PROJECTS_DIR/<id>` a new git repository with a README and one commit (as `CREW_GIT_AUTHOR`, else your git identity, else your owner name), adds it to T3 as a project, sets the agent up without a restart and lets it greet you in its chat. Such an agent lives in `CREW_HOME/agents/<id>/` (`agent.json`, its area text in `area.md`, next to its rules and memory), not in the agents file, so back up `CREW_HOME`.

An agent of either kind can get another look from its page, and "Archive agent" there takes it out of the apps without deleting anything: its chat, memory, project folder and T3 project stay, and "New agent" → Archived brings it back. A `"look": "<body>-<colour>-<crest>"` entry in the agents file (for example `"round-teal-gear"`) gives an agent from the file a bird too; without one the apps show its initials. The bodies, colours and crests are listed in `docs/ARCHITECTURE.md`, section 21.1.

Open **Meetings** above the project list and select 2–12 birds. **Start meeting** calls the group together. Only the highlighted bird hears you. Browse other chats, Tasks or servers during the call, then use the call bar to return. **Call again** in recent meetings calls the birds that actually joined. **Edit** lets you add birds or remove those that are busy or unavailable. The last 20 group meetings are saved on this device or in this browser.

For a voice meeting across servers, use matching HTTPS addresses in `CREW_ENVIRONMENTS` and the same `CREW_PEER_KEY_FILE` on each server. Both servers need the continuous meeting protocol. Say “Switch to Work”, “Switch to project Orbit” or “Connect me to bird Beta on Work”. The voice and live captions switch together, and only that bird gets your next question. The chat you’re reading stays open. Each bird keeps its own conversation. “Go ahead” invites the first bird with a raised hand. With updated servers a visiting bird can also transfer the call through the host, even if it cannot connect back to the host itself. See section 31 of `docs/ARCHITECTURE.md` for the protocol and local audio test.

In a meeting, ask the bird to draw what it means. Click or tap a shape, arrow, label or table cell and ask “How does this work?” The highlight shows what the presenting bird will see with your question. Tab moves between objects, Enter or Space selects one and Escape clears the selection. Previous drawings stay available for reference as read-only thumbnails. See section 32 of `docs/ARCHITECTURE.md`.

The server's front agent, the one `CREW_FRONT_AGENT` names (without it project commands are off), can do this for you with `crew project create|list|archive|restore|remove`, and with `--on <Server>` on another of your servers whose `CREW_ADMIN_FROM` names this one (`docs/ARCHITECTURE.md`, section 33); it never archives or removes itself. `crew project remove` never deletes anything: it moves the folder to `CREW_PROJECTS_DIR/.trash/<id>-<yyyymmdd-hhmmss>`. Crew never empties the trash; when you are sure, delete an entry yourself (`rm -rf ~/projects/.trash/<entry>`), or bring it back with `crew project restore <id>`.

`profiles/andrei/` in this repository is a complete real example: six agents and their area files.

### Rules every agent follows

The shared rules are `agents/SHARED.md` (super agents) and `agents/SUBAGENT.md` (sub-agents). They belong to the code: they describe the `crew` command and the message headers, and they change with them, so do not fork them. They refer to the owner's global Claude Code rules in `~/.claude/CLAUDE.md`: write there what holds for all your agents, for example the language you write in, the server's name for links (`http://<server>:<port>`, never `localhost`) and how many CPUs and how much memory the agents share. The rules are written for an owner who writes in Russian and is called "he"; change your area files or your global rules where that does not fit.

## 4. T3 Code

- T3 runs as the same user, as its background service (`t3 up`, `t3 status`).
- Crew finds `t3` and T3's database itself (`T3_HOME`, `T3_BIN` above). It uses the `t3` of the version that runs, so `t3 update` needs no restart of Crew and a newer version T3 has only downloaded is left alone; while T3 is down it runs no `t3` command.
- Optional: [Talia](https://github.com/talialabs/talia), a server with T3 Code's interface, in its place. Set `CREW_T3=talia` in `crew.env`, take out `T3_HOME` and `T3_BIN` if they point at T3 Code, and restart Crew. Wherever this guide says `t3`, use `talia` (`talia project add …`), and Talia's settings are in `~/.talia/userdata/settings.json`. Agents get Talia's names for the tools with their next message. Agents' current threads have to be in Talia too, for example by its import from T3 Code (`talia import`); an agent whose thread is not there starts a new context from its memory. Links of sub-agents started before the change still open T3 Code.
- Optional, saves about 25 000 tokens per new agent context: a lighter Claude for super agents. In T3 Code's settings add a provider instance with the Claude driver, id `claudeCrew`, display name `Claude · Crew` and launch arguments `--settings <repo>/config/super-agent.settings.json`, then set `CREW_PROVIDER=claudeCrew`. The same settings turn off Claude Code's own auto memory for super agents: they keep their memory in Crew's folder only, and ask Crew before each tool call (a hook to `http://127.0.0.1:4830/hooks/pre-tool`) so that in a call the agent says a sentence before it runs anything; if your `CREW_PORT` is not 4830, change the port in that URL. Also give the instance «Auto-compact after» `570000` and set `CREW_HARD_CAP_TOKENS=330000`: Crew never changes an agent's context during a call, and with Claude Code's automatic window a long call can reach the point where Claude Code cuts the context down to a summary and the agent loses its rules (at about 367 000 tokens; with `570000` at about 537 000). In T3's `~/.t3/userdata/settings.json` it looks like this:

  ```json
  "providerInstances": { "claudeCrew": { "driver": "claudeAgent", "displayName": "Claude · Crew", "config": { "launchArgs": "--settings /home/you/projects/crew/config/super-agent.settings.json", "autoCompactWindow": "570000" } } }
  ```
- Optional, keeps long sub-agent tasks fast: compact sub-agent contexts early. Claude Code compacts a context when it nears its auto-compact window, and every request of a long task gets slower and dearer as the context grows. The automatic window of a 1M model changes with Claude Code's versions (compaction at about 970 000 tokens at the start of December 2026, at about 367 000 at the end of it); a window of its own keeps the point where you want it. In T3 Code's settings add one more provider instance with the Claude driver, id `claudeSub`, display name `Claude · Sub-agents` and «Auto-compact after» `433000` (Claude Code compacts about 33 000 tokens below it, so at about 400 000), then set `CREW_SUB_PROVIDER=claudeSub`. Your own threads keep Claude's default. In `settings.json`, next to `claudeCrew`:

  ```json
  "claudeSub": { "driver": "claudeAgent", "displayName": "Claude · Sub-agents", "config": { "autoCompactWindow": "433000" } }
  ```

  Create the instance before you set `CREW_SUB_PROVIDER`.
- Recommended: give sub-agents their rules, brief and messages back the moment Claude Code compacts their context. Without this Crew does it only with your super agent's next message, and until then the sub-agent works from a summary that has lost most of them. Put the `hooks` part of `config/sub-agent.settings.example.json`, with the path of your checkout, into the Claude Code settings your sub-agents run with: `~/.claude/settings.json`, which also covers every instance that gets that file in its launch arguments. The hook runs only after a compaction. In a session that is not one of Crew's sub-agents, and when Crew is down, it prints nothing and never fails; at most it waits 5 seconds. If your `CREW_PORT` is not 4830 or your `CREW_HOME` not `~/crew`, set them in front of the script's path in each line (`CREW_PORT=4831 /home/you/…`). It adds about 4% to a sub-agent's context, 7% at most. To undo it, delete those lines. How it works: `docs/ARCHITECTURE.md`, section 29.
- Optional: another Claude subscription for some agents' sub-agents (a work account, say). Sign Claude Code in to it in its own folder (`CLAUDE_CONFIG_DIR=~/.claude-work claude`, then `/login`), add a Claude instance whose home folder (`config.homePath` in T3's settings) is that folder, and name it in that agent's `subProvider`, or let the agent pick it with `crew sub instance <id>`. Give the instance the same settings your own Claude has, since Claude Code reads `settings.json` and `CLAUDE.md` from that folder, not from `~/.claude`: `"launchArgs": "--settings /home/you/.claude/settings.json"` brings your settings, Crew tells sub-agents on such an instance to read `~/.claude/CLAUDE.md`, and `autoCompactWindow` as for `claudeSub`. Crew checks that subscription's usage like your own (it reads the sign-in from `<homePath>/.credentials.json`), names it when its limit pauses a sub-agent, and the agent can move the sub-agent to another instance with `crew sub switch`:

  ```json
  "claudeWork": { "driver": "claudeAgent", "displayName": "Claude · work", "config": { "homePath": "/home/you/.claude-work", "launchArgs": "--settings /home/you/.claude/settings.json", "autoCompactWindow": "433000" } }
  ```
- Optional: keep agents working when your own Claude limit runs out. Sign in a second subscription as above (`claudeWork`), and add one more instance on the same folder for super agents, with Crew's super-agent settings, then name both as fallbacks in `crew.env`:

  ```json
  "claudeCrewWork": { "driver": "claudeAgent", "displayName": "Claude · Crew · work", "config": { "homePath": "/home/you/.claude-work", "launchArgs": "--settings /home/you/projects/crew/config/super-agent.settings.json", "autoCompactWindow": "570000" } }
  ```

  ```sh
  CREW_PROVIDER_FALLBACK=claudeCrewWork
  CREW_SUB_PROVIDER_FALLBACK=claudeWork
  ```

  When your subscription's limit is reached, or has 3% or less left (`CREW_FALLBACK_LEFT`), Crew starts a new context for each super agent there with its next message (its rules, its memory, the recent chat and the turn the limit stopped), moves sub-agents the limit stops with their brief, instructions and last reports and continues them at once, and starts new sub-agents and `crew bg` jobs on the fallback; the apps show a banner while it lasts. Once your limit has reset, everything Crew moved goes back to your own subscription the same way. A sub-agent on an instance an agent chose on purpose (`subProvider`, `crew sub instance`, `--instance`) is never moved. More subscriptions: add their instances to both lists, in order.

  For one agent only, in an order of its own: name the chains in its entry in `agents.json` (or its `agent.json`), for example `"provider": ["claudeCrewWork", "claudeCrew"], "subProvider": ["claudeWork", "claudeSub"]`; the agent can set the second one itself with `crew sub instance claudeWork claudeSub`. The other agents stay as they are, and `crew.env` needs no fallback for it. New work starts on the first subscription again as soon as it has room; sub-agents that are already at work stay where they are until that one runs out, and the agent itself goes back after a long pause, so nobody loses context for it.

### Subscriptions and bird settings

Open the usage indicators in the sidebar on Mac or web, or above the chat list on iPhone. On web, choose **Subscriptions & birds** in the usage details. If there are no readings, open the gauge in the same place.

**Accounts** lists the configured providers, their instances and any plan and usage windows they report. Each reset is in your device’s time zone. Multiple instances can share a subscription. The projects listed under it include current threads, project defaults and Crew’s sub-agent and fallback routes. Birds on fallback and proxy routes are potential users. A proxy can choose among several accounts. The same account limit applies across those projects. T3 currently reports no separate quota for each project. Refresh reads T3’s cached limits and asks Crew’s Claude meters for an update, subject to their cooldown. A stale percentage is a previous reading. An unavailable limit or reset is unknown. This screen has no billing or reset actions.

**Birds** shows each bird’s current thread and the model Crew will request on its next turn. Choose a model or voice to save it for just that bird. A turn in progress keeps its model. New speech uses the saved voice. Crew offers Opus and Fable for eligible Claude birds. For a bird configured on Codex, the picker shows native text models that T3 verifies for its own instance, including Astra when available. If the catalog is unavailable, the existing choice stays in place. A Codex bird stays on its configured account even when a Claude fallback has room. Linked T3 chat copies keep their own model. Other providers can appear under Accounts even when Crew cannot switch models on them.

**Allow this bird to change its own model and voice** is off by default, including for existing birds. Turn it on for a bird to use `crew model <listed-id>` or `crew voice <id>`. The Claude shortcuts are `crew model opus` and `crew model fable`. The bird can always check its choices and permission with `crew model` and `crew voice`. Turn the switch off to keep future changes under your control. This leaves the current choices in place. If someone else changed the settings while you were editing, refresh before choosing again.

## 5. The `crew` command

Super agents talk to Crew through the `crew` command in their T3 threads. T3 threads have `~/.local/bin` on `PATH`:

```sh
mkdir -p ~/.local/bin
ln -sf "$PWD/cli/crew.ts" ~/.local/bin/crew
```

`node` must be on `PATH` inside T3 threads as well. `crew --help` lists the commands. The command reads `~/.config/crew/crew.env` for `CREW_HOME` and `CREW_PORT`, so keep those in the file and not only in the service.

## 6. Voice

```sh
install -m 600 /dev/null ~/.config/crew/keys/elevenlabs.key
nano ~/.config/crew/keys/elevenlabs.key
```

Put the key alone in that file. Never commit or print it. By default ElevenLabs handles both transcription and spoken replies. Each agent gets a voice from `config/voices.json`.

### Speechify for spoken replies

1. Keep the ElevenLabs key for live calls, voice messages and uploaded recording transcription. Save the Speechify API key alone in `~/.config/crew/keys/speechify.key` with permissions `600`.
2. Set `CREW_VOICE=speechify` in `~/.config/crew/crew.env` and restart the server. Remove any ElevenLabs overrides of `CREW_TTS_MODEL`, `CREW_VOICE_ID` or `CREW_VOICES` when switching. Check that `/healthz` reports `"voice":"speechify"`.
3. Choose a voice for each agent in Crew. The first default is Vasilisa. The Russian and English voices in `config/voices.speechify.json` use Simba 3.5. Calls stream 24 kHz PCM. Greetings and previews use cached MP3s.

Speechify keys are read on each synthesis request. If Speechify refuses a request, Crew does not charge another provider for speech. Crew’s ElevenLabs meter continues to show ElevenLabs usage. Check Speechify usage in its own dashboard. Set `CREW_VOICE=elevenlabs` and restart to use the previous voices. Crew remembers each provider’s selections separately.

## 7. Run Crew as a service and reach it over Tailscale

```sh
mkdir -p ~/.config/systemd/user
sed -e "s|/path/to/crew|$PWD|" -e "s|/path/to/node|$(readlink -f "$(command -v node)")|" deploy/crew.service > ~/.config/systemd/user/crew.service
systemctl --user daemon-reload
systemctl --user enable --now crew
sudo loginctl enable-linger "$USER"
journalctl --user -u crew -n 20
```

The log shows `crew: listening on http://127.0.0.1:4830 (…, 1 agents, owner Alex, settings /home/you/.config/crew/crew.env)`. A wrong setting stops the start with a one-line reason (`crew: cannot start: …`). Another line, `crew: ws hosts: box.example.ts.net, box, loopback, any IP address`, lists the names the WebSocket takes; an app that never connects is using a name not in it (the server logs it as `ws-host-rejected`): add that address to `CREW_ALLOWED_ORIGINS`.

HTTPS is needed for the microphone and notifications in the browser and for the iPhone app. `tailscale serve` gives the server a certificate on your tailnet; pick a port no other `tailscale serve` entry uses (`tailscale serve status`):

```sh
sudo tailscale serve --bg --https=8443 http://127.0.0.1:4830
```

Crew is now at `https://<server>.<tailnet>.ts.net:8443` from your devices on the tailnet. Put that address into `CREW_ALLOWED_ORIGINS` and restart: `systemctl --user restart crew`.

Checks:

```sh
curl -s http://127.0.0.1:4830/health
crew devices
```

`/health` answers `{"ok":true,…}` with `t3.dbReadable` and `t3.cliOk` true. Open the web address, pick an agent and write to it: the first answer can take a minute while the agent's first T3 thread starts.

## 8. iPhone app

1. Install Tailscale on the iPhone and sign in to the same tailnet as the server.
2. Install Crew from the TestFlight invitation.
3. On first start the app asks for the server: `wss://<server>.<tailnet>.ts.net:8443/ws` (the same host and port as the web app, path `/ws`). It can be changed later in Settings.

The TestFlight build is signed by its publisher's Apple team, bundle id `dev.aiadevs.crew` (Crew's default `CREW_IOS_BUNDLE_ID`). Apple delivers pushes for an app only with a key of the team that signs it. So there are two ways to run it:

- **Without push.** Leave the `CREW_APNS_*` settings empty. The app works while it is open: chats, voice messages, calls you start. No notifications, no badge, and an agent's call does not ring while the app is closed.
- **With push.** The publisher of the TestFlight build creates an APNs key for you in their Apple developer account (Certificates, IDs & Profiles → Keys → +, Apple Push Notifications service) and gives you the `AuthKey_<KeyID>.p8` file, the Key ID and the Team ID; they can revoke that key at any time. A Topic Specific key for the bundle id, Production environment, is enough for a TestFlight build. Andrei's side of inviting a tester and handing over such a key (Russian): `docs/IPHONE-GUIDE-RU.md`, section 4. Then, on the server:

  ```sh
  node --no-warnings scripts/install-apple-key.ts apns <KeyID> <path to the .p8 file>
  ```

  It checks the key and writes it to `~/.config/crew/keys/apns-AuthKey_<KeyID>.p8` (mode 600), printing only the path and a fingerprint. Delete the copy you received. Add to `crew.env`:

  ```sh
  CREW_APNS_KEY_FILE=~/.config/crew/keys/apns-AuthKey_<KeyID>.p8
  CREW_APNS_KEY_ID=<KeyID>
  CREW_APNS_TEAM_ID=<TeamID>
  ```

  Restart Crew (`journalctl --user -u crew -n 5` shows `crew: push to iPhone on (bundle dev.aiadevs.crew)`), open the app once so it registers, then `crew devices` lists the iPhone and `crew push-test` sends a test notification. `docs/ARCHITECTURE.md`, section 16, explains the errors Apple can answer. Open questions then also show on the locked iPhone as one card with answer buttons (a Live Activity); that needs Broadcast turned on for Push Notifications on the App ID that signs the app (Certificates, IDs & Profiles → Identifiers), and until it is, questions arrive as ordinary notifications. `CREW_LIVE_CARDS=off` keeps them notifications.

The Mac app is the same app built for the Mac (Mac Catalyst, `docs/MAC.md`): install TestFlight from the Mac App Store, then Crew from the same invitation, with Tailscale on the Mac and the same server address. It needs no APNs key: it shows its own notifications while it runs, and while you use it the phone's pushes are held back as with the web page.

Your own build instead of TestFlight: `ios/README.md`. Put your team in `ios/project.yml` (`DEVELOPMENT_TEAM`) and your bundle id in `ios/Config/Crew.xcconfig`, register the App Group `group.<your bundle id>` for the app and its share extension (sharing from other apps needs it), regenerate the project with `xcodegen`, set `CREW_IOS_BUNDLE_ID` to that bundle id and use an APNs key of your own team.

## Updating

```sh
cd ~/projects/crew
git pull
npm ci
npm run build
systemctl --user restart crew
```

Coming from a version before 2026-12-22, Crew moves each agent's memory from `index.md` to `memory.md` and `recent.md` at that restart by itself, with a copy of the old folder in `CREW_HOME/agents/<id>/memory-backups/`. To see first what would move, or to do it by hand, stop Crew after `npm run build` and run the script before you start it again:

```sh
systemctl --user stop crew
node --no-warnings scripts/move-memory.ts --dry-run
node --no-warnings scripts/move-memory.ts
systemctl --user start crew
```

`--undo` puts the old files back (then start the version you came from: this one moves them again). With another `CREW_HOME` than `~/crew`, add `--home <path>`.

A restart ends a call in progress; agents keep their memory and their chats. `CHANGELOG.md` lists what changed, per TestFlight build of the iPhone app; `Unreleased` is what `main` has beyond the last build.

## Development

```sh
npm run dev       # fake T3, fake voice, example agents, port 4831, data in .dev-home
npm run dev:web   # Vite on top of it
npm test
npm run typecheck
npm run test:e2e  # MOCK_PORT=<free port> when another run uses 4874
```

At most two e2e runs go at once on the server, however Playwright is started (`CREW_E2E_MAX`); a third waits for a slot and prints which runs hold them. A run ends itself after 15 minutes.

Tests never read `~/.config/crew`. `docs/ARCHITECTURE.md` is the contract: a change to behaviour, protocol, settings or layout updates it in the same commit, and a change to setup updates this guide. A change merged into `main` adds its line under `Unreleased` in `CHANGELOG.md`; its header has the rules, including the step for a new TestFlight build.
