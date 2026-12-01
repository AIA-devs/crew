# Grok Bot features and what Andrei needs from them

Compiled on 2026-11-30 from Grok Bot's docs (docs.grok.com/grok-bot: get-started, computer-and-apps, faq, bots, chat-and-collaboration, skills-routines-and-automations, approvals-security-and-privacy, team-bots, teams-and-enterprises, vault, settings-and-notifications, files-and-results), its announcements (introducing-grok-bot 2026-08-11, grok-bot-more-plans 2026-08-26, grok-bot-1-0 2026-11-11) and the unofficial Lovelace Loom changelog (checked 2026-11-28).

Target: one "super agent" per project (RVN work, HeartBit, maybe life later), reached by voice, hands-free; workers run as T3 threads that Andrei does not have to follow but can open; Claude only; personal use.

Verdicts: **Now** = part of the first working version. **Have** = already covered by claude-box, T3 Code or Claude Code. **Later** = worth adding once the core works. **No** = not needed.

## Bots and roles

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Create bots, one job per bot | Now | One super agent per project, set up by config, no creation UI |
| Primary bot that checks in and coordinates the others | Now | This is the super agent |
| Bots create focused bots | Now | Super agent starts worker threads in T3 |
| Change a bot's behaviour by telling it | Now | Saved into the super agent's rules file |
| Name, avatar, pin, sections, hide, duplicate | No | |
| Templates and marketplace, starter bots | No | |
| Delete a bot with its memory | No | Delete the folder |

## Chat, apps, platforms

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Desktop and phone apps with sync | Have | T3 for the screen; voice through the call |
| Composer: attachments, images, @mentions, replies | Have | T3 |
| Redirect work in progress, "Stop now" | Now | By voice: the super agent sends the change to the worker (`t3 thread send`), or interrupts it |
| Search across history | Later | "What did we decide about X" answered from memory |
| Draft cards for outgoing email and Slack | No | Agents do not write to people on his behalf |
| 38 languages | Now | Russian voice |
| X Chat, themes, multiple accounts, send-key setting | No | |

## Voice

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Live two-way voice chat with a bot | Now | The core |
| Transcript after the call | Now | Saved to the project memory and visible in T3 |
| Calls remember earlier calls and chats | Now | From the project memory |
| Voice, speed, language settings | Later | One good Russian voice first |
| Reconnect after a dropped call | Later | |
| Voice memos from the bot | Later | Async updates when a call is not convenient |
| Rate a call | No | |
| Bot cannot call the user (Grok Bot lacks it) | Now or next | Andrei wants hands-free; the super agent calling him is the trigger. Decide whether version 0 starts with him calling in |
| No voice in group chats | No | No group chats needed |

## Computer, browser, live view

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Persistent cloud computer that works while the laptop is closed | Have | claude-box |
| One computer shared by all bots | Have | Workers get their own git worktrees |
| Live view of the bot's screen | Later | Workers stay openable in T3; a browser view only if UI checks need it |
| Take over for SSO, CAPTCHA, device approval | Later | Rare for coding work |
| Shared `/workspace` files | Now | The project memory lives in files |
| Disk-full warning | Later | Worktrees can fill the 48 GB disk shared with other agents |
| Update, recover, reset the computer | No | |
| Route traffic through the user's desktop | No | |
| Run commands on the user's desktop | No | |
| Teach a task by recording the browser | No | |
| Delegate coding to Cursor Cloud Agents | Now | Equivalent: workers are T3 threads |

## Apps, connectors, accounts, payments

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Connect apps (Gmail, Slack, GitHub, Linear, Notion and more) | Later | Only what a project needs; GitHub through `gh` already works |
| Custom MCP connectors | Have | Claude Code |
| Secrets never shown to the bot | Now | As a rule: secrets through the secret request tool, never in chat |
| Bot email address, email triggers, forwarding | No | Maybe for a life agent later |
| Vault, 1Password, saved cards, wallets, batch payments | No | |
| Shopping, hotels, phone calls to businesses, gift and refund helpers | No | |

## Memory and learning

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Keeps preferences, rules, facts and a dated work log | Now | The project memory: decisions, one line per task, rules |
| Decides on its own what to save; "remember this" | Now | |
| Facts shared across bots (name, time zone) | Have | Global `~/.claude/CLAUDE.md` |
| Ask what it knows, correct, forget | Now | By voice |
| Reset a conversation but keep memory | Now | The chosen design: every conversation starts with a fresh context built from memory |
| Separate memory for people, profile, instructions, projects | Now | Simplified: tasks, decisions, rules |
| Skills shared across bots | Have | Claude Code skills |
| Notices dropped threads and follows up | Now | Part of the daily summary: stuck or silent workers |
| Suggests improvements to how it works | Later | |
| Import memory from another AI | No | |
| Team learning with approval | No | |

## Schedules and always-on

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Work continues with the app closed | Have | claude-box and T3 |
| Routines on a schedule | Now | One routine: the daily standup call with batched questions |
| Event triggers (GitHub, Linear, Sentry, PagerDuty, Slack, email, webhooks) | Later | No inbound webhooks: claude-box is closed from outside |
| Warning that busy routines burn the weekly usage | Now | Show how much of the weekly Claude limit workers spent |
| Ask whether to keep routines after a long absence | Later | |

## Approvals and safety

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Approval with Allow once, Always allow, Deny | Now | By voice; every decision is repeated back before it is sent |
| Plain-language rules: allow automatically, ask first | Now | A rules file per super agent; Andrei's global rules already say no PRs, no GitHub writing on his behalf |
| What happens when an approval is not answered | Now | Must be decided (spec question on silence) |
| Model-based Auto Review of every action | No | Workers run like his T3 threads |
| Prompt-injection defence | Now | As a rule for workers reading web pages |
| Enterprise hooks, audit logs, retention | No | |

## Several bots

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Several bots working in parallel | Have | T3 threads |
| Chief of staff above specialists | Now | The super agent |
| Bots hand work to each other | Now | Super agent and its workers only, through T3 |
| Group chats with 2 to 6 bots | No | Andrei wants fewer entry points, not more |
| Super agents of different projects talking to each other | No | |

## Teams and meetings

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Team bots, roles, private chats, Slack and Teams apps, sharing | No | Personal tool |
| Joins Meet, Zoom and Teams calls and sends a summary | Later, maybe | Could feed RVN meeting decisions into the project memory; heavy |

## Files and results

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Attachments up to 20 files | Have | T3 |
| Results that separate facts, assumptions, completed actions, pending approvals, open questions | Now | The CEO-style report format |
| Editable pages: reports, dashboards kept up to date by a routine | Later | A status page per project |
| Library of results | Later | |
| Draw on an image to request edits | Later | RECAPP already records change requests on the page |
| Image and video generation | No | |

## Notifications

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Per-bot notifications, phone alert if not answered in about 3 minutes | Now, minimal | A call or a notification only when a worker is blocked; everything else waits for the standup |
| Attention states in the sidebar | Have | T3 |

## Models and plans

| Grok Bot feature | Verdict | Note |
|---|---|---|
| Router picks the model, model not shown | No | Claude only; later maybe a provider per worker |
| Weekly usage pool, on-demand spend | Now | Visibility of the weekly Claude limit |

## What Grok Bot does not have and Andrei needs

| Need | Verdict |
|---|---|
| The agent calls him (hands-free trigger) | Now or next |
| Every question re-briefs him like a developer to a CEO: the task, what was done, how it works, the decision, the recommendation | Now |
| Questions batched into a daily standup; immediate call only when work is blocked | Now |
| Fresh context per conversation built from durable memory, so the super agent never has to be closed | Now |
| Workers stay openable in T3 for manual checks | Have |
| Visual review of finished work through RECAPP when he is at a screen | Later |
| Russian voice | Now |
