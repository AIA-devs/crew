# Changelog

What changed in Crew for the people who use it: the web app, the iPhone and Mac apps, the server and the agents. Newest first, in the spirit of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

- A release is a TestFlight build of the iPhone app, named as TestFlight shows it: `0.1.0 (8)` is version 0.1.0, build 8. Its section lists what changed up to the commit the `release` branch pointed to for that build.
- The server and the web app have no versions: they change when an install deploys `main` (build and restart). Their changes are listed under the first build whose `release` commit contains them, so they can be live on a server before that build ships.
- `Unreleased` is what is merged into `main` and in no build yet.

How to keep it:

- A change merged into `main` adds its line under `## Unreleased` in the same commit or merge, in its group: `Web and iPhone`, `iPhone`, `Mac`, `Web`, `Server and agents` (add the group if it is missing, in that order). One short sentence about what the user gets, not how it is built; a fix starts with `Fixed:`. Tests, refactoring and docs that change nothing for the user get no line.
- Moving `release` (a new TestFlight build) turns `## Unreleased` into `## <version> (<build>) - <yyyy-mm-dd>` in the commit `release` will point to, with a new empty `## Unreleased` above it. The build number is the last one plus one (Xcode Cloud numbers every run, a failed one too, and since 2026-12-03 every push to `release` makes two runs, the iPhone's and the Mac's; `scripts/asc.ts runs` shows the latest); the heading names the iPhone build, the Mac group names the Mac build; if the build comes out with another number, correct the heading on `main`.
- `.gitattributes` merges this file with `merge=union`, so lines added on parallel branches are kept without a conflict. After a merge, check that your line is still under `Unreleased`: a merge across a release can put it into that build's section.

## Unreleased

## 0.1.0 (78) - 2027-01-02

### Web and iPhone

- Live demos open on your device, so you can tap, type and scroll directly in the app and hand the same page back to the bird.
- Meeting diagrams rearrange branches to fit your screen and let you open a node to ask about the steps inside.

## 0.1.0 (76) - 2027-01-02

### Web and iPhone

- Choose birds across servers in Meetings, then call the same group again or edit it from Recents.
- Browse another project, chat or server while your call, microphone and presentation stay active.
- Ask for a bird by voice to switch the audio, live captions and your next question while keeping your chat open.
- Meeting diagrams fit the screen. Tap a part and ask about it, even if you select the next part before transcription finishes.
- Tap a live demo to try the same test app as the bird, ask about it and hand control back.
- Open Subscriptions & birds to check shared limits and reset times, see which projects use each account and choose each bird’s model, voice and permissions.
- Fixed: reconnecting while starting a meeting can no longer join another device’s call with the same bird.

### iPhone

- Crew asks for microphone access before dialing your first call, so you have time to answer the prompt.
- Fixed: answering or declining a call from the lock screen reaches the server that rang, even when another server is open.

### Mac

- Close the bird’s info panel with × and reopen it from the call header.

### Web

- Close and reopen the bird’s info panel while the call stays on screen.

### Server and agents

- Fixed: a visiting bird can hand the meeting back or pass it to another bird through the host even when it can’t reach the other servers itself.
- Codex birds can keep using Astra or switch to another available model on their account, with their own limits and reset times.
- Fixed: private questions stay with the intended bird when a switch fails, a guest leaves or you continue the call on another device.

## 0.1.0 (74) - 2027-01-01

### Web and iPhone

- Fixed: in a call every phrase reaches the bird you are talking to. A call moves only when you ask for a bird, a project or a server by name, or address one and say what you want; “давай”, “переведи” or a sentence about another bird no longer do anything to it.
- Fixed: after a call each bird remembers its own part of it, also when one call went through several birds.
- Fixed: an answer that comes after you hang up or move to another bird is in that bird’s chat.
- Fixed: you can hang up from another device, and a hang-up while the connection is down ends the call as soon as it is back.
- Fixed: in a Russian call Crew says in Russian when your words did not get through.
- Fixed: what you say while the connection is down is not lost: when the call is over, it goes as a voice message to the bird you were talking to, or Crew tells you that it was not sent.
- Fixed: a phrase broken by a lost connection reaches the bird whole, and a slow connection in the middle of a phrase no longer makes the bird answer before you finish.
- Fixed: when you switch birds in the middle of a phrase, the phrase goes to the bird you said it to.
- Fixed: what you say right before you hang up reaches the bird, also when it was still being recognised.
- Fixed: when a bird you switched to says goodbye, the call ends instead of saying that the connection broke, and every bird that was in the call notes what was decided.
- Fixed: when a bird calls you while you talk to another one, its reason is in its chat.

### Server and agents

- Fixed: when a sub-agent stops on a permission prompt or a question in T3 Code, its agent sees at once what is asked: the command, or the tool and its input, and the reason, or the question with its options. Until now it learned only that there was a prompt.
- Sub-agents write long scripts to a file instead of nesting them in a command, so Claude Code's safety check stops them less often.
- The agents' rules speak of making and removing projects only on a server where that is turned on (`CREW_FRONT_AGENT`).

## 0.1.0 (73) - 2026-12-31

### Web and iPhone

- Drawing steps appear faster, arrows are easier to see on small screens, and labels move out of the way of nearby lines.
- The iPhone and Mac open drawings with a built-in viewer, saving a download when a bird starts presenting.

### Web

- Captions keep their own space so the diagram stays still while a bird talks.

### Server and agents

- Birds can draw connected blocks, sequences and tables with three new layouts on an updated server.

## 0.1.0 (71) - 2026-12-31

### Web and iPhone

- On the web, iPhone and Mac, stay in one call as you ask for a bird by name or switch to another project or server. Meetings between servers require updated Crew servers with a shared peer key.
- See which birds have a hand up and say “go ahead” to hear the first one, or call on any bird you choose.
- Watch a bird draw a diagram or use a live test app, expand it to full screen and reopen the last presentation from its thumbnail.

### Server and agents

- Crew can work with [Talia](https://github.com/talialabs/talia) instead of T3 Code: set `CREW_T3=talia` in `crew.env`. Agents then know Talia's tools by their names, and thread links open Talia. Without the setting nothing changes.
- Each server and project can have its own orchestrator, and each bird keeps its own conversation when you switch.
- Birds can reuse diagram templates across your servers without sharing the labels, screenshots or task details.
- Your front agent can create, archive, restore and move projects to the trash on the servers you allow.
- You can choose Speechify for spoken replies while keeping ElevenLabs for transcription.

## 0.1.0 (69) - 2026-12-27

### Web and iPhone

- Any file you attach can be up to 500 MB, instead of 25 MB.

### iPhone

- Share from any app straight into a chat: tap Share, pick Crew, pick the chat, add a few words if you like, send. It takes documents, photos, videos, several at once, links and selected text. You are back in the app you came from at once, and the upload goes on by itself. When Crew cannot be reached, the message waits in its chat and is sent later, or you retry or delete it there.
- Pressing mute in the middle of a phrase in a call sends what you had said at once, whichever way you mute: the button, the system's call screen or a headset. If you had said nothing, it only mutes. The Mac app does the same.
- Fixed: on the iPhone and the Mac, a call in a noisy place works. Clatter, street noise, music and people talking farther away no longer interrupt the agent, hold its answer back or keep your sentence open, and you can still interrupt it by speaking. Where people talk around you, it no longer stops at every word of theirs; it waits for a voice about as loud as yours. A sound that the transcription takes for a word in some foreign script no longer reaches the agent. In a quiet place a quiet voice and a short "yes" count as before. Somebody speaking nearly as loud as you is still taken for you.

### Mac

- ⌘F searches the open chat's whole history, also messages from weeks ago, voice messages and calls: Return goes to the older match, ⇧Return to the newer one, Esc closes. ⇧⌘F searches the chat list.

### Server and agents

- Fixed: when a pause or the mute button cuts what you say in a call into several messages, you hear one answer to all of it, not one for each piece. Two separate questions are answered in one go.
- Fixed: muting in the middle of a phrase in a call no longer loses what you had said, also with an app that does not send it itself: Crew ends the phrase about 2 seconds after the sound stops.
- A file is taken only when the server's disk keeps room, and the app says so when it does not. Agents look at a large file's size first and read it in parts.
- Fixed: an answer in a call that a noise cut off goes on from the sentence where it stopped, and one you had not heard any of yet is said after all. What you stop with your words stays stopped.
- Fixed: calling an agent that is in the middle of something is no longer met with silence. Your words reach it at once, its answers are spoken in the call, a second call right after the first starts clean, and the thinking sound goes on until you are answered. When the agent cannot answer soon, Crew says once that it is there.
- Fixed: when T3 restarts while an agent works, the job is done once. Until now T3 went on with it and Crew sent your message again as well. Crew sends it again only when T3 does not go on.
- Fixed: a message the agent had not read yet when T3 stopped is no longer lost or left waiting for good. It gets its answer after the restart; the same goes for messages T3 kept back after an error or a stop, as soon as a later turn has completed.
- Fixed: `crew sub done` and `crew sub stop` also remove a sub-agent's clean worktree when its commits reached the base branch by rebase or cherry-pick, under other hashes; the branch stays.
- Agents think harder in the text chat: at effort xhigh instead of high. Calls stay at medium.
- Fixed: what a sub-agent sent with T3's `send_to_user` while it worked was lost; its super agent now gets it with the end of that turn.
- Fixed: an agent's long conversation is no longer cut down to a summary behind Crew's back. Crew saves the memory and starts a new context before Claude Code would compact it, at 330,000 tokens today; if a compaction happens all the same, Crew notices it, recovers what was lost into the memory files and starts a new context.
- Fixed: after a new context an agent is no longer flooded with messages that its memory was brought up to date. What changed comes in one short message, or a few when it takes longer than 10 minutes, without repeats.
- Agents doubt what they are about to tell you and look it up first. They say by themselves when something is not normal, answer "why" with the cause, and ask before they change a process you run with them.
- When an agent writes your words into its memory and they are not what you said (a part left out, words you did not say, a question taken for a decision), it learns so at once, with your real sentence, and can correct the line.
- Shortening a long task file no longer files away what you said or decided unnoticed: the agent is told each such line that went, and that a decision of yours holds until you change it.
- Fixed: shortening a long task file took fresh facts and the line about the sub-agents at work and left old ones. Now what is older than yesterday goes first, and the agent is told when a file is better split into several tasks.
- One agent can use another Claude subscription first and yours only when that one is at its limit, and go back by itself, while all other agents stay on theirs; the banner names the agent that moved. Set it with `provider` and `subProvider` in the agent's entry, or `crew sub instance <first> <next>`.
- Fixed: a sub-agent that works for a long time no longer forgets its rules, its task and your words when Claude Code cuts its context down to a summary: Crew gives them back word for word, and your later corrections win over the original task.
- Fixed: a sub-agent moved to another Claude subscription was told that background notices and other agents' messages had come from its own agent; now only what its agent sent stands under that name.
- Sub-agents wake their agent only when something matters to it: a turn with nothing but news ("still waiting for the tests") ends silently, which saves usage. If a silent sub-agent has nothing left that would wake it, Crew wakes it itself.
- A sub-agent's news with `(silent)` as its last line no longer wakes its agent either; the text stays in the sub-agent's thread.
- A tool or service on the server can write straight to a sub-agent, with `crew notify <agent> --sub <id>`: its super agent is not woken, and gets the message, with the reason, only when the sub-agent cannot take it.
- Fixed: an agent or sub-agent stopped by a Claude usage limit while its own background commands still ran did not go on after the reset, and a sub-agent woke its agent with an empty report each time one of them ended. Now it goes on by itself after the reset, or on the next subscription as soon as its background commands have ended.
- Fixed: Crew no longer deletes a closed sub-agent's temporary folder while a git worktree or clone in it holds work that is saved nowhere else, and `crew sub done` and `crew sub stop` say when the folder goes or why it stays.
- Fixed: when a message of yours reaches an agent while it is writing its answer and T3 Code lets that answer finish (from 0.1.18 on), you get both answers, in the chat and in a call, not only the last one; an agent gets the whole report of its sub-agent.
- Fixed: Crew works with the version of T3 Code that runs, also when T3 Code has downloaded a newer one or was updated while Crew stayed up, and leaves T3 Code's data alone while it is down.
- `crew sub done` and `crew sub stop` take `--unmerged`: a clean worktree goes although its commits are not in the base branch, once you agreed to leave them out; the branch stays, so no commit is lost.

## 0.1.0 (67) - 2026-12-23

### Web and iPhone

- Crew has a new logo, app icon and colours, light and dark, on the web, the iPhone and the Mac: four letters in one block, coal and lime. The bright lime is only on buttons and marks, the chat stays calm; your own messages are pale green instead of lavender.
- On a call the agent stands on a tile in its own colour, and the ring around it shows who has the word: lime while it speaks, green while it listens, amber while it thinks.

### iPhone

- On the iPhone and the Mac large titles and names have their own typeface; buttons, tags and counters are rounded squares.
- The iPhone app opens on a lime screen with the logo, coal in the dark theme, and its icon follows the dark and tinted home screens.
- All four buttons above the chat list, Settings and New agent too, are always in sight; they no longer hide in a "…" menu. The small logo no longer slides in between them when you scroll.

## 0.1.0 (65) - 2026-12-23

### iPhone

- Fixed: on a slow connection the iPhone and Mac apps said "Connected" and showed nothing new for hours. After a break they now load only what changed, wait for a slow first load instead of starting again, and say "Updating…" until everything is there.
- On the iPhone and the Mac a new task shows at once, with a clock until the server has it, also without a connection; it is kept when you quit and is never added twice.
- On the iPhone and the Mac pinning a chat and sleep mode show at once, and what you did on a slow connection no longer jumps back or reads "not delivered" while the app is still catching up.
- On the iPhone and the Mac a voice sample that does not start is tried once more before the app says it couldn't play it, and the app logs why.
- Text in an opened text or Markdown file can be selected with a long press and copied.
- Fixed: on the iPhone and the Mac a folder whose items are all closed no longer says that it is empty; it says how many items are closed.

### Mac

- Fixed: text in a file opened beside the chat could not be selected. In text files and Markdown you now select with the mouse, also across paragraphs, and copy with ⌘C, Edit > Copy or a right click; a double click takes a word, a triple click the paragraph or line. In PDFs the same works, as before.

### Server and agents

- When a Claude login is lost, Crew tells you at once with a message and a call, also at night and without needing Claude for it. Everything that ran on it pauses and goes on by itself once you have logged in again, with every message that was not answered.
- Fixed: turns that failed because of a lost Claude login made agents start over and lose what they were doing.
- Sub-agents run tests that start the real Claude few at a time and one after another, to keep the Claude login they share safe.
- After every start of a new context Crew goes over the whole conversation before it and writes into the agent's memory what was decided, said and found there; you do not wait for it.
- An agent's memory is two files now, lasting rules and facts, and what is going on; both go whole into every new context. Crew moves the old file by itself at its start; `scripts/move-memory.ts` does it by hand, with a dry run and an undo.
- A rule of yours changes only on your own later words, and a line you told an agent to forget does not come back.
- "What I remember" also shows an agent's facts, what is recent and the lines replaced last.
- `crew remember`, `crew note`, `crew forget` and `crew task` let agents write to their memory without editing files by hand.
- Fixed: when an agent rewrote the state of a task with `crew note --state`, the old state was gone. It is kept now, line by line with the date, and so is what Crew takes out of an agent's notes on what is recent; only what you tell an agent to forget is deleted, and lines that merely resemble it stay.
- Agents follow clearer rules: they say when something you wait for is finished, also right after a call, set a reminder for a promise with a time, answer you first in a call and then tell the news, and check a sub-agent's result against what you decided before they pass it on.
- Fixed: `crew say --help` sent you the message "--help" and `crew bg --help` started a job. `--help` now only prints the help, for every `crew` command, and an option a command does not have is an error.
- On a weak connection the apps load about four times faster: the server compresses what it sends.
- Agents decide themselves which Claude subscription their sub-agents and background jobs spend; a choice of yours still wins.
- Agents no longer start over when Crew's rules or their own area change: they keep the conversation, and the next message tells them what changed.
- A new context of an agent carries the last 40 messages of the chat instead of 6, and the state and decisions of the task under discussion.
- `CREW_LONG_CONTEXT` names agents whose context may grow past the usual size while you are in the conversation, up to 500,000 tokens; it is then refreshed in a pause of an hour.
- An agent's context is no longer dropped while its background work still runs; if such work is lost after all, the agent knows and tells you.
- Fixed: a message an agent sent while still working, instead of at the end, stayed in T3 Code and never reached the chat.
- Fixed: agents called a finished sub-agent unfinished because their list said only "idle"; it now says when its last turn ended.
- `scripts/context-stats.ts` counts how often agents' contexts are dropped, and why.
- Fixed: a folder inside a project's `.claude`, such as `.claude/work`, looked empty and only its Markdown files opened. Pictures, HTML, JSON, PDFs, videos and other ordinary files there now list and open; settings, keys and tokens stay closed, and so does everything but Markdown in `~/.claude`.
- Fixed: when a message reached an agent in the middle of its work, the agent could take the steps that message had cut off for forbidden, and stop to ask. It now knows nobody refused them, checks what was already done and goes on.

## 0.1.0 (63) - 2026-12-22

### iPhone

- Fixed: a chat opens at the newest message, or at the "Unread messages" line, and never far up in the history; the history no longer goes empty after a send, when a message arrives or when the keyboard opens.
- Fixed: the "Unread messages" line no longer comes back after a restart over messages already read on another device.

### Mac

- Fixed: switching to a chat shows the newest message, or the "Unread messages" line, also when the chat was left scrolled up, and never far up in the history; the history no longer goes empty after a send or when a message arrives.
- Fixed: the "Unread messages" line no longer comes back after a restart over messages already read on another device.
- Fixed: a double click on a message's text selects a word and a triple click its paragraph instead of starting a reply; to reply, double-click beside the text or the bubble, or right-click → Reply. TestFlight shows this Mac build as 0.1.0 (62).

### Server and agents

- Fixed: closed sub-agents left their temporary files on the server until the disk filled up; Crew now removes them three days after the sub-agent's worktree, so pictures linked from a report open until then.
- Fixed: an agent or sub-agent moved to another Claude subscription, or back, lost its rules and forgot what it was doing; now it has its rules, its memory or brief, and the work it was in the middle of.
- Agents and sub-agents run on Claude Opus 5.6 instead of 5.5, at the same effort; `crew bg` jobs stay on Sonnet and Fable stays the smarter option.
- Background jobs (`crew bg`) run on Claude Sonnet 5.6 instead of 5.5, at the same effort.
- Agents think harder in the chat (effort high, Fable xhigh) and stay quick in calls (medium); a new context starts at the right level too, and `crew model fable` switches the agent at once.
- Background jobs (`crew bg`) think at high instead of low, still on Sonnet.
- Agents write shorter and plainer: the answer first, no bold headings, lists, recaps or offers at the end, no retold sub-agent reports and no list of sources.
- A sub-agent that waits for events by design, such as a pipeline lead, can be parked (`crew sub park <id>`): the watchdog stops reporting it idle until its next turn; stuck or failed runs are still reported.

## 0.1.0 (60) - 2026-12-18

### Web and iPhone

- "Waiting for you" is now "Tasks", and its first section is your own to-do list: add a task, tick it off or back, tap its title to rename it, swipe or × to delete; done tasks stay struck through below the open ones. Open tasks count on the Tasks row in grey. Also on the Mac, where the menu command is now Tasks (⌘0); TestFlight shows it as Mac build 0.1.0 (61).

### Server and agents

- Agents can add, tick off, rename and delete tasks on your to-do list when you ask them (`crew todo`).
- Fixed: after a Claude usage limit reset, agents moved to another subscription went back only with their next message, so an agent nobody wrote to stayed on the other subscription for hours; now idle agents and the sub-agents Crew moved go back at once, and a running turn goes back when it ends. Sub-agents of an agent with a chosen instance stay where they are.
- Fixed: a warning that ended while the app was closed or in the background stayed on screen after the app reconnected; now it goes away.
- Sub-agents spend less on checks: the full local checks once before the merge, CI only when the change needs it, one background wait instead of polling, and a stop after the merge instead of watching CI.

## 0.1.0 (59) - 2026-12-16

### iPhone

- You can attach videos up to 2 GB from Photos, Files or the share sheet; in the chat they show a picture and their length, and a tap plays them full screen. A video over 1080p or 200 MB is compressed on the phone first, and the upload goes on with the phone locked or another app open. Also on the Mac, where videos are dragged in or pasted and go as they are.
- A video file an agent links opens in a player in the file viewer. Also on the Mac and the web page.

### Server and agents

- An agent gets a video you send as a file, a sheet of frames from it and a transcript of its sound (the frames and the transcript need ffmpeg on the server).
- Fixed: after a restart of Crew, agents could go back to a Claude subscription whose usage limit was still reached; now they stay on the other one until the limit resets or has room again, and the Claude usage indicator keeps its last values through a restart.

## 0.1.0 (57) - 2026-12-15

### iPhone

- A message you are typing is kept in its chat until you send it, with the reply you started and the attachments already uploaded, through switching chats, quitting, a crash or a restart of the phone. A message sent while the server could not be reached is kept too and goes out once it can. Also on the Mac.
- The Flock is now a board like Miro's: the birds in the middle and everything they started as circles growing outward from them, with arrows for who messages whom, two when they write both ways; drag to look around, pinch to zoom, tap a circle to open its thread in T3. New sub-agents appear without moving the rest. Also on the Mac.
- Fixed: a GIF showed as a still picture; now it plays, looping, in the chat, full screen, in a file opened from a link and in the attachment before sending, and Share sends the GIF itself; animated PNG and WebP play too. A GIF pasted into a message is no longer turned into a still picture. Also on the Mac.
- Fixed: in a long chat with the keyboard open, the round ↓ button tapped far up sometimes left the chat empty, with no button to bring the messages back; now it always brings you to the newest message.

### Mac

- The Flock board moves with a drag or a two-finger scroll and zooms with a pinch or ⌘-scroll; right-click a circle for its details.
- Fixed: the app could crash when the message field resized its text while the pointer was over the window, for example when a long message was sent.

### Server and agents

- An agent's sub-agents and background jobs can run on another Claude subscription: set per agent, or by the agent itself with `crew sub instance`; `crew sub switch` moves a sub-agent to another subscription, and a pause on a subscription's usage limit now names that subscription.
- When your Claude subscription's usage limit runs out, or has almost nothing left, Crew moves agents, their sub-agents and background jobs to your next subscription with their context instead of pausing them, and back to yours after the reset; a banner says so while it lasts.

## 0.1.0 (54) - 2026-12-14

### iPhone

- Flock: the bird button above the chat list opens a live tree of everything that runs: every agent with its sub-agents, Claude sub-agents and delegated tasks inside their threads, background shells and the threads outside Crew that talk to them, with lines between those that message each other; tap any of it to open its thread in T3. Also on the Mac.
- Fixed: in a long chat the round ↓ button did nothing after scrolling far up, and sometimes stayed at the very bottom of the chat; now it always brings you to the newest message and is only there while you are away from the bottom. A message sent while scrolled far up also brings the chat down again. Also on the Mac.
- Fixed: a long chat sometimes opened several screens above its newest message, and starting a reply or opening the keyboard while scrolled up could throw it far up; now it opens at the newest message and stays where you are. Also on the Mac.

### Mac

- The Flock opens from the bird button in the sidebar or with ⇧⌘L, in up to three columns; right-click anything in it for its details and its link. TestFlight shows it as Mac build 0.1.0 (55).
- Fixed: a chat left scrolled far up and opened again after new messages came stayed where it was; now it opens at the "Unread messages" line.
- Fixed: the app could crash while the pointer moved over a chat that was changing, for example right after saving a secret card, sending a message or closing a picture in the side pane.

### Server and agents

- The server sends the apps the Flock tree while it is open, from Crew and the T3 database, refreshed every 3 seconds.
- Fixed: a super agent's message to a sub-agent that was working waited in T3's queue until the sub-agent's turn ended (minutes, sometimes over an hour); now it reaches the running turn at once, and the sub-agent acts on it in that turn.
- Fixed: a message to a working sub-agent still waited for its whole turn when T3 had queued something behind that turn (such as the result of a task the sub-agent delegated), and the sub-agent's last activity stopped updating, so it looked silent while it worked; now the message goes into the running turn and the activity stays current. A message to a sub-agent whose turn waits on a T3 prompt is held by Crew and goes into that turn as soon as the prompt is answered.

## 0.1.0 (52) - 2026-12-11

### iPhone

- Fixed: typing right after pasting a long text could leave the line you type on hidden under the bottom edge of the message field; the field now keeps the end of what you type, paste or dictate in view.
- Calls report how each piece of the agent's voice arrived and played (breaks, delays, lowered volume, the system volume), so choppy or quiet sound in a call can be traced afterwards. Also on the Mac.

### Mac

- Fixed: a long text pasted or dictated into the message field left the field on its first lines, and the field jumped as a long message passed six lines; now it scrolls to the end of the added text and keeps the caret in view. TestFlight shows it as Mac build 0.1.0 (53).
- The agent page on the right is open by default: every launch starts with it open in every chat. Closed, it stays closed until you open it again or restart the app, and closing a file brings it back.

### Server and agents

- When Claude's usage limit runs out, the agents and their sub-agents pause instead of failing: one short notice and a banner say until when, nothing else is sent to them meanwhile, and right after the reset Crew tells each stopped one to continue where it left off and says so.
- Calls log where the time of every spoken answer goes: when the agent's text came, how fast ElevenLabs answered each sentence, how sending kept up with playback, the network backlog and the server load; `crew diag --call <id>` shows it as `call-say` lines.
- Fixed: in `crew diag`, an agent's answer that waited while Andrei kept talking and was then dropped showed as `silent`, as if the agent had said nothing; it now shows as `dropped`.
- Fixed: in a call, when Andrei added words while the agent was answering, the agent said the cut-off start of its answer and then the whole answer again from the beginning; now the cut-off start is not said.
- Agents now propose a fix to the agent that maintains Crew (`"maintainsCrew": true` in the agents file) when a Crew feature works badly, the same Crew problem keeps coming back or a Crew rule gets in their way; without such an agent they bring it to you.
- Fixed: in a call the agent stopped after four sentences and said «Подробности в чате» instead of the rest, while the call screen showed the whole text. Now it says its whole answer, adds nothing, and the call screen shows exactly the words it says.
- A super agent can create another super agent when you ask it for a separate agent: `crew agent create`, in its own project folder, optionally bound to an existing T3 thread that becomes the new agent's conversation, with a first brief in its memory. The new agent's chat says who created it.

## 0.1.0 (50) - 2026-12-10

### Web and iPhone

- A switch above the agent list moves between your Crew servers, for an owner who runs more than one: list them in `CREW_ENVIRONMENTS` on each server. Also on the Mac, where TestFlight shows it as build 0.1.0 (51).

## 0.1.0 (48) - 2026-12-10

### Mac

- Fixed: on macOS 27 the window's content came out larger than the window at launch, so an opened chat ran past the window's right and bottom edges, with the call and agent page buttons and the message field cut off, until the window was resized. TestFlight shows it as Mac build 0.1.0 (49).
- The Mac app also logs where the chat, its header, its messages and its message field lie in the window when a chat opens, so a chat that does not fit can be traced afterwards.

## 0.1.0 (47) - 2026-12-09

### Web and iPhone

- The iPhone app reports to Crew when it hangs, crashes or is killed while in front, so a problem can be traced from its log afterwards. Also on the Mac.

### Mac

- The Mac app also logs the window's size, position, screen and zoom at launch and whenever they change, so a window that opens at the wrong size can be traced afterwards. TestFlight shows it as Mac build 0.1.0 (46).

### Server and agents

- `crew app-log --since 17:50` shows what the Mac and iPhone apps reported about their window, hangs, memory and crashes for a time window; kept 30 days.
- Fixed: prompts sent back to a Crew bird during a context refresh now wait for its new T3 Code thread.

## 0.1.0 (45) - 2026-12-08

### Web and iPhone

- Create a voice chat from New Agent, with an optional T3 Code thread link to discuss a separate copy and send requested prompts to the original. This is also available on Mac.

### Mac

- Fixed: Crew could lose access to audio during calls when the microphone and speaker formats differed. This is included in Mac build 0.1.0 (44).

## 0.1.0 (42) - 2026-12-06

### iPhone

- Fixed: an agent's call never rang the iPhone; it now comes as a real phone call, on the lock screen and with Crew closed, and you answer or decline it right there.
- Fixed: a tap on the round ↓ button in a chat did nothing; it now scrolls to the newest message, and the button goes away as soon as the chat is at the bottom.

### Mac

- Fixed: the window could open with the interface larger than the window and cut off at the edges until it was resized.
- Fixed: a click on the round ↓ button in a chat did nothing; it now scrolls to the newest message, and the button shows only while you are scrolled up. TestFlight shows it as Mac build 0.1.0 (43).

### Server and agents

- `crew push-log` shows when an agent's call could not ring an iPhone and why (no VoIP token, no device, push off).

## 0.1.0 (41) - 2026-12-05

### iPhone

- A double tap on a message, or beside it, starts a reply to it, as a swipe does.

### Mac

- Fixed: the window could freeze when you switched chats while typing in the composer.
- A double click on a message, or beside it, starts a reply to it and puts the cursor in the composer; it no longer selects a word, a drag still selects text.
- Fixed: Esc in the composer did not cancel a reply. TestFlight shows it as Mac build 0.1.0 (40).

## 0.1.0 (39) - 2026-12-05

### Mac

- Fixed: the window could freeze right after you sent a message with an attachment or a pasted picture.
- ⌘+ and ⌘− (View → Zoom In, Zoom Out) make the whole window larger or smaller, from 85 % to 200 %: text, icons, buttons, avatars, the call button, the composer, the file pane and sheets alike; the size stays after a restart. The default is now 115 %, a notch larger than before; ⇧⌘0 (Actual Size) returns to it.
- Long text in the composer no longer freezes the window when the chat column is narrow, as with the file pane open or the window zoomed in. TestFlight shows it as Mac build 0.1.0 (38).

## 0.1.0 (37) - 2026-12-05

### Web and iPhone

- Small usage indicators beside the chat list: how much of the Claude subscription limit and of the ElevenLabs credits is left, and how much went in the last 24 hours, amber when that pace would use it up before the reset; a tap shows each limit, when it resets and when it was checked. Also on the Mac.

### iPhone

- A link to a folder on the server opens it as a file tree: open folders in place, tap a file to view it, go up through the path bar to "Workspace", the agents' projects, worktrees, agent memory and temp files, never beyond them. The agent page has a Files button for the agent's project, and a file's menu has Show in Folder.

### Mac

- Folders open as a tree in the file pane beside the chat, as on the iPhone; the folder button in the sidebar and View → Files (⇧⌘E) open the Workspace. TestFlight shows it as Mac build 0.1.0 (36).

### Server and agents

- Folders in the apps are limited to a workspace: every agent's project folder, `~/projects`, T3 worktrees, `~/crew/agents` and the temp folder (`CREW_WORKSPACE` changes it); keys, settings and hidden files are never listed.
- Crew checks the Claude limits (with Claude Code's sign-in on the server) and the ElevenLabs credits every 5 minutes and keeps 8 days of readings for the 24-hour figure; `CREW_USAGE=off` turns it off.

## 0.1.0 (34) - 2026-12-05

### iPhone

- The agent page's voice row opens the list of voices: listen to each in Russian or English straight from the app, even offline, and pick the agent's voice. Also on the Mac.

### Mac

- The voice list on the agent page, as on the iPhone: the samples are inside the app and play at once. TestFlight shows it as Mac build 0.1.0 (35).

## 0.1.0 (32) - 2026-12-05

### Mac

- A file of any type copied in Finder attaches with ⌘V, as a picture does; before, ⌘V pasted its name. "+" → Files and File → Attach File… (⇧⌘A) take any file too.
- Return sends a voice message while it records, also a question card's voice answer.
- The chat list shows a light grey background under the pointer on every chat but the selected one. TestFlight shows it as Mac build 0.1.0 (33).

### Web

- Return sends a voice message while it records; a file copied in Finder and pasted into the chat attaches instead of pasting its name.

## 0.1.0 (30) - 2026-12-05

### Mac

- Sheets open much larger, sized to the window: Settings, New agent, Look, Name and Character and the answer sheet take over half its width and most of its height, Select Text and files opened from a sheet even more. TestFlight shows it as Mac build 0.1.0 (31).

## 0.1.0 (28) - 2026-12-04

### Mac

- Fixed: "Other answer…" on a question card, in a chat or in Waiting for you, crashed the app; it opens the answer sheet again. TestFlight shows it as Mac build 0.1.0 (29).

## 0.1.0 (26) - 2026-12-04

### iPhone

- Select Text in a message's menu shows the message formatted, without Markdown marks, so a copied part is clean text. Also on the Mac.

### Mac

- Fixed: the text of messages can be selected with the mouse: drag across it, double-click a word, then ⌘C; Copy in the right-click menu copies the selected part. TestFlight shows it as Mac build 0.1.0 (27).

### Server and agents

- Fixed: a new agent's chat starts with its greeting, without a "Context refreshed from memory" line above it.

## 0.1.0 (24) - 2026-12-04

### Web and iPhone

- New agent: the "+" above the chat list creates a super agent right from the app: a name, its bird (body, colour, crest), what it does and, if you like, its character. Crew makes its project folder a git repository and a T3 project, and the new agent greets you first. Any agent's bird can be changed from its page, and "Archive agent" there takes an agent out of the list without deleting anything; New agent → Archived brings it back. Also on the Mac.

### Mac

- New agent in the sidebar header, the Look section and Archive agent on the agent page, as on the iPhone. TestFlight shows it as Mac build 0.1.0 (25).

### Server and agents

- An agent created in the apps keeps its definition in Crew's folder (`~/crew/agents/<id>/`) and its project in `CREW_PROJECTS_DIR` (default `~/projects`); creating, archiving and restoring an agent need no restart.
- Super agents can write to each other: one that hits a fault in another agent's area tells that agent (`crew tell`), which fixes bugs in its own area without asking you and answers back (`crew reply`); you see every message as a short line in both chats.
- A sub-agent's report, or one from a thread Crew follows, can no longer pass a line off as your words or as another agent's message: such lines reach the agent quoted.

## 0.1.0 (23) - 2026-12-04

### iPhone

- A server file opens full screen; PDFs show right in the app, and a Markdown file can be edited and saved back to the server: Preview and Edit switch with a button, and Crew asks before it drops unsaved changes or overwrites a file that changed meanwhile. Also on the Mac.

### Mac

- A file from the chat opens in a pane beside the chat instead of a small sheet in the middle; it stays while you switch chats, the divider between them drags, and ⌘S saves an edited Markdown file.
- ⌘R starts a voice message (⌘R again sends it, Esc cancels); ⌘1…⌘9 open the first nine chats of the list. TestFlight shows it as Mac build 0.1.0 (22).

### Server and agents

- Markdown files can be saved from the iPhone and Mac apps: only Markdown files of at most 1 MB that Crew may open, and never over a version changed on the server meanwhile.

## 0.1.0 (21) - 2026-12-04

### Mac

- Fixed: the agent page slides out the moment you click the agent's name, and the chat no longer jumps: messages keep their width and place while the page slides in over the right of the chat. Before, the chat re-wrapped first and the page came about a second later. Question and secret cards are never wider than the chat beside the page. TestFlight shows it as Mac build 0.1.0 (20).

## 0.1.0 (18) - 2026-12-04

### Mac

- Fixed: the window could freeze after you opened and closed the agent page in a chat while the last three chats were kept; the page now starts sliding once it is drawn instead of skipping the start of the motion. TestFlight shows it as Mac build 0.1.0 (19).

## 0.1.0 (17) - 2026-12-03

### Mac

- Choosing another chat is quicker: the chat shows about 0.15 s after the click instead of 0.25–0.3 s, and one of the last three chats you opened shows in about 0.07 s.
- The agent page opens and closes in one motion with the chat: the chat narrows and widens together with the page instead of jumping to its new width first, and stays at its last message. TestFlight shows it as Mac build 0.1.0 (16).

## 0.1.0 (15) - 2026-12-03

### Mac

- A call opens in place of the chat, with the chat list and the agent page still beside it, as on the web page; an incoming call shows there too. Choosing another chat during a call turns it into the call strip. Before, the call screen covered the whole window. TestFlight shows it as Mac build 0.1.0 (14).

## 0.1.0 (13) - 2026-12-03

### Web and iPhone

- Photos no longer set a message's width: a message is as wide as its text up to the usual maximum (at least about 300 points when it has a photo), the photo fills that width up to 340 points high and shows its middle when it is taller, and a click or tap opens it whole. Before, a tall screenshot squeezed its text to two or three words a line. Also on the Mac.

### iPhone

- With a hardware keyboard, Return sends the message and Shift+Return makes a new line; the on-screen keyboard is unchanged.
- Fixed: the time and ticks of your message of several lines could cover the end of its last line; also on the Mac.

### Mac

- The Mac window looks like a Mac messenger: the Crew logo on top of the chat list with search and settings under it, a header bar over the chat with the agent's name, status, call and agent page buttons side by side, the current call as a strip over the chat instead of in the chat list, and messages at most half the chat's width. TestFlight shows it as Mac build 0.1.0 (12).
- Fixed: Return in the message field inserted a new line instead of sending; now Return sends, Shift+Return or Option+Return makes a new line.
- Fixed: the Edit button in the chat's top corner did nothing; it is gone from there, and name and character are edited from the agent page (the button on the right of the chat header, or ⌘I).

### Server and agents

- Fixed: every agent hangs up after your goodbye, also one that has not yet picked up the latest rules: each call now reminds it how to end the call. HeartBit used to stay on the line.
- Fixed: an agent picks up changed rules once you have not talked to it for a while (about three hours): Crew starts it a new context on the current rules. Before, an agent kept the rules its context started with for days, so HeartBit and Chats said «Есть что обсудить» without putting it on your list to discuss.

## 0.1.0 (11) - 2026-12-03

### Mac

- Crew for the Mac, from the same TestFlight invitation as the iPhone app: chats in a sidebar with the chat beside it and the agent page as a side panel, menus and shortcuts (⌘1–9 chats, ⌘0 Waiting for you, ⇧⌘C call), Return to send, files dragged in from Finder, and its own notifications with Yes, Answer and Reply while it runs; while you use it, the phone stays quiet as with the web page. TestFlight shows it as Mac build 0.1.0 (10).

### Server and agents

- Fixed: background helpers that an agent or sub-agent starts (sub-agents, long commands) keep working after its turn ends, for up to four hours. Crew used to close the agent's process seconds after the turn, which stopped them before they did any work.
- Fixed: when an agent decides to stay silent but writes a thought next to `(silent)`, that thought no longer reaches your chat, your notifications or a call.

## 0.1.0 (9) - 2026-12-02

### Web and iPhone

- Fixed: the "Waiting for you" row now stays at the top of the chats list on the iPhone and on a phone-sized web page also when nothing waits, so it is always easy to find.
- "Waiting for you" also lists your own open pull requests (also those your agents opened for you), with their review and checks state and a button to open them on GitHub; review bots' and other people's pull requests are not listed.
- Notifications sound like a little bird: a short soft «ти-ву» instead of the standard sound, on the iPhone and in the web page (still silent in sleep mode and when a push comes quietly).

### Server and agents

- Fixed: background-task notifications and T3's own updates in an agent's thread no longer show up in the chat as your messages.
- The server file viewer also refuses files without an extension whose name contains credential, secret or token.
- Agents keep this changelog: every change merged into `main` adds its line here, every TestFlight build gets its section.
- Your messages, voice messages and card answers reach the agent at once, also in the middle of its turn, instead of waiting until that turn ends.

## 0.1.0 (8) - 2026-12-02

### Web and iPhone

- "Waiting for you": one list across all agents on top of the chats, with question cards answered in place, missed calls with Call back and items to discuss with Done.
- Agent memory: see what an agent remembers and correct or forget a line (the settings menu on the web, Settings on the iPhone).
- Paths to server files in agent messages open in a viewer for Markdown, text, images and audio; other files download.
- Voice message transcripts fold to one line until opened.
- Fixed: the typing indicator stayed on after you answered a card while only the agent's sub-agents were working.

### iPhone

- Fixed: the open chat went black after the app came back from the background.

### Web

- A card answered in the "Waiting for you" list shows its delivery tick, as in the chat.

### Server and agents

- Calls: the agent says a sentence before any tool, speaks its reply sentence by sentence while it is written, and never reads out its stored thinking.
- Calls: one speech language per message, no cut inside a code block, and the unspoken rest of a message is spoken when the agent's turn ends.
- Phone pushes are held back while the Crew tab on the Mac is shown and was used in the last 10 minutes; for 2 minutes after you leave it they arrive silently.
- Fixed: control lines such as `[[topic: …]]` leaked into chat messages, `crew say` and call captions.

## 0.1.0 (7) - 2026-12-02

### Web and iPhone

- An agent's reminders and watchers are listed on its page and can be removed (swipe or long press on the iPhone).

### iPhone

- The lock screen question card and the question notification show every answer option as a button, up to six.

### Server and agents

- Reminders and watchers for agents: `crew later` wakes an agent at a time or on a schedule, `crew watch` when a shell check succeeds.
- An agent shows as working while its own thread is busy, even with a question card open, so your next message gets the typing indicator at once.
- Stopping Crew closes its T3 session cleanly.

## 0.1.0 (6) - 2026-12-02

### Web and iPhone

- Calls play a soft cue when your phrase is taken and a quiet tick every 2 seconds while the agent thinks.

### iPhone

- Calls match the web call: the same animated figure and rings on a dark stage, ringback until the agent picks up, live speech streaming, and the greeting is no longer lost while the audio starts.
- Pinned chats are ordinary rows at the top of the list, as on the web, instead of big avatars.

### Web

- The agent's voice stops when it arrives while you are already speaking.

### Server and agents

- Calls handle talking over each other: a phrase that arrives after you started speaking again is held and joined with your next words, an answer that starts as you speak is stopped, and the agent answers all your words at once.

## 0.1.0 (5) - 2026-12-02

### Web and iPhone

- Delivery and read ticks on your messages and answered cards: a clock until Crew has it, ✓ accepted by Crew, ✓✓ delivered to the agent, coloured ✓✓ the agent started on it.
- Long recordings (meetings, talks, up to 500 MB) can be attached: Crew transcribes them with speakers and the agent reads the transcript. On the iPhone also from the share sheet.

### iPhone

- Open questions show on the lock screen as one Live Activity card with answer buttons.
- Swipe to reply no longer fights vertical scrolling or fires together with a tap on a quote, link or menu.
- Fixed: a new message pulled the chat down while you were reading a long one.

### Server and agents

- Question pushes carry a Question or Urgent subtitle with the task.
- Faster answers: an agent's thread stays warm for ten minutes after each of its turns, and in calls while the call rings or runs and five minutes after.
- A call no longer starts a fresh context for an agent with a large one.
- Sub-agents and background jobs can run on their own T3 provider instance (`CREW_SUB_PROVIDER`), so their contexts compact early.
- `crew sub send` refuses a sub-agent with over 400k tokens of context unless `--force`; a finished sub-agent's worktree is removed when it is clean and merged.
- Every new agent context gets the repository's branch and remotes; agents check the state of things before stating it.

## 0.1.0 (4) - 2026-12-02

### iPhone

- Answer T3 secret requests in the app: a secure field with Save securely and Decline; the value is never stored on the phone.

### Web

- The Mac tab holds phone pushes back only while it was used in the last minute.

## 0.1.0 (3) - 2026-12-02

### iPhone

- Native iOS design for the chats list: logo title, sleep pill, activity, badges, search, swipe and long-press actions.
- Native chat screen: grouped bubbles with tails, swipe or long press to reply, a context menu with Select Text and Share, the unread divider, a question card with an answer sheet, and photo, file and pasted image attachments with upload progress.
- The agent page as a contact card: Call, Pin and Open T3, the list to discuss, sub-agents, name and character, voice and model.
- Restyled call screens: tinted background, animated figure with level rings, live captions, Speaker, Mute, Message and End buttons, a small pill for a minimised call, haptics and VoiceOver.
- Settings as a native form with sleep mode first.

### Server and agents

- Crew tracks when your messages are delivered to an agent and when the agent starts on them.

## 0.1.0 (2) - 2026-12-02

### iPhone

- The app takes the web's look: its fonts, colours in light and dark, logo, agent avatars and call figures, with a theme choice.
- The app asks for its server address on first start instead of having one built in.
- Fixed: calls failed with "Another call or app took the audio"; the call audio now restarts in place and resumes after interruptions.
- The app closes its connection in the background, so notifications arrive.

### Web

- Agents get names and characters, a list to discuss, and a live line on what they are doing, in the chat and in calls.
- Sleep mode, and chats pinned from their row menu.
- Attach files and screenshots to a message; a chat opens at an "Unread messages" line.
- T3 secret requests show as secure cards; the answer goes to T3 and never into the chat.
- Type in a call: the agent gets your text as your words and answers aloud.
- Side panels resize by dragging their edges.
- The screen stays on during a call.
- Fixed: pastes from dictation apps were lost in Chrome on macOS; a long paste kept the caret out of view.

### Server and agents

- Phone pushes are held back only while that agent's chat is on screen somewhere or Crew is the active tab on the Mac; a stale page no longer holds them back.
- Calls: a phrase that looks cut off waits for its continuation, the agent also hangs up after an early goodbye, and your words are never sent twice.
- Agents ask for tokens and keys through secure cards (`request_secret`), and use the list to discuss, sleep mode and a fast model for quick background jobs.
- Crew can be installed by other people: the owner's name, agents, T3 paths, voice key and allowed origins come from the install's settings in `~/.config/crew/`, and `README.md` is the install guide.
- `crew diag` reads call and app diagnostics.

## 0.1.0 (1) - 2026-12-01

The first TestFlight build of the iPhone app.

### iPhone

- The iPhone app: chats with replies, Markdown and day separators, question cards (Yes, options, words or voice), voice messages, calls while the app is open, the agent sheet with sub-agents, light and dark theme, and an offline copy of the last messages.
- Push notifications for messages, question cards and calls.

### Web

- The web app redesigned with an English interface and bird figures for the agents.
- A voice picker with previews in the agent panel, and the call speech speed in the settings.
- Reply to a message: a double click or swipe quotes it, the sent message links back, and the agent gets the quote.
- A paste that lands outside any field, such as from a dictation app, goes into the message box.
- Calls: a call from another agent opens minimised, accepting it opens that agent's chat, ringback when you call, the agent's voice ducks as soon as you speak, and a phrase ends after 0.6 seconds of silence.

### Server and agents

- Crew v0: the server, the web app, voice calls with your super agents, the super agent and sub-agent rules, and the memory lab.
- Every agent has its own voice from an 18-voice catalogue; call speech streams on ElevenLabs and plays faster with the pitch kept; your speech is transcribed while you talk.
- Calls stay responsive: the agent speaks before it starts tools, your words reach its running turn, results are spoken when the call is quiet, and the agent hangs up after a goodbye.
- Calling an agent with a large context starts a fresh one; it rings back until the agent picks up.
- Sub-agents: no limit on how many run at once, each starts in the background on its own worktree, and `crew bg` runs quick background jobs.
- Messages you type straight into an agent's T3 thread show in Crew, and threads other orchestrators launch can be followed in Crew.
- Super agents answer in one sentence, never repeat themselves, and keep your open questions for one conversation instead of a pile of cards.
- The server registers iPhones, tracks where you are looking and sends pushes; `crew devices` and `crew push-test` check them.
