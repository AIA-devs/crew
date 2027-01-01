# Crew for iPhone: research and plan

Written 2026-12-01. Andrei's answers are in section 8; M0 is done (section 7).

## 1. What the app must do

Everything Andrei does in Crew today, on the phone, also when the app is closed:

- Agent list with status and counters; chats with text, Markdown, voice messages, call rows, notices.
- Question cards: Yes, options, free text, voice answer; answering from the notification without opening the app.
- Calls: outgoing; incoming when the app is closed or the phone is locked; hands-free with the screen off (on the street, phone in the pocket, AirPods).
- Open Meetings above the server picker and select 2–12 birds. The first one hosts the call. Minimise to browse chats, Tasks or another server. The call bar stays above navigation and reopens the same meeting. Recent meetings offer Call again and Edit.
- During a meeting, tap a bird or ask for it by name. The microphone and timer stay on as the speaker changes. People shows the order of raised hands and the contacts for each project and server. Open the last presentation from its thumbnail or expand the live one without changing speakers (ARCHITECTURE.md sections 31 and 32). Calls on servers without a meeting floor keep the call controls described in section 30.
- Notifications for agent messages, cards and calls; badge with the attention count.
- Reply to a message (the feature coming to the web), sub-agents panel, voices.
- Replaces Telegram for RVN.

## 2. Options

| | PWA (installed web page) | Native Swift/SwiftUI | Hybrid (WebView chats + native calls) | React Native / Expo |
|---|---|---|---|---|
| Cost | 0 | Apple Developer Program 99 USD/year | 99 USD/year | 99 USD/year |
| Message and card notifications when closed | Yes, Web Push (iOS 16.4+, Home Screen only) | Yes, APNs | Yes, APNs | Yes, APNs |
| Answer a card from the notification | No action buttons on iOS web push | Yes (buttons and text field) | Yes | Yes |
| Incoming call when closed or locked | No. Only an ordinary notification with one sound; no ringing screen | Yes: PushKit VoIP push → CallKit full-screen call, lock screen, AirPods | Yes | Yes, through community modules |
| Call with the screen off / app in background | No: the page is suspended | Yes (CallKit audio session) | Yes for the native call part | Yes, native module |
| Echo cancellation | Browser's (known problem on speakers) | Apple voice processing (same as FaceTime) | Native | Native module |
| Reuse of today's code | Whole web app | Protocol and server; UI rewritten | Web UI as is | Little: the web UI is React DOM, not RN |
| Builds from claude-box (Linux) | Yes | No, needs a Mac (Xcode Cloud or his Mac) | No | Yes (EAS cloud builds) |

PWA fails the main requirement: calls when the app is closed. React Native adds a JavaScript bridge without reusing the UI. The choice is between native and hybrid.

**Recommendation: native SwiftUI.** A real messenger feel, CallKit calls that ring on the lock screen and run with the screen off, Apple echo cancellation, on-device speech recognition as an option later. Cost: each new chat feature is built twice (web and iOS); agents do that cheaply, and the protocol is shared.
Hybrid is about a week faster to the first version and gets web features for free, but chats in a WebView feel like a web page, and the WebView and CallKit fight over the audio session, so the call part has to be native anyway.

## 3. How push and calls reach the iPhone over Tailscale

- Pushes do not need the phone to reach the server. Crew sends them **outbound** over HTTPS/2 to Apple (`api.push.apple.com`, JWT signed with an APNs `.p8` key); Apple delivers them to the phone over its own connection. claude-box stays closed from the internet.
- Everything else (WebSocket, audio, answering a card) goes from the phone to `https://claude-box.tail44dc01.ts.net:8443` through Tailscale. Tailscale for iOS keeps a broad VPN On Demand policy by default, so iOS starts the tunnel by itself when the app connects after a push. Andrei needs the Tailscale app on the phone, signed in to his tailnet, On Demand left on.
- **Incoming call:** `crew call` → Crew sends a VoIP push (payload: call id, agent, reason) → iOS wakes the app → the app shows the CallKit call at once (iOS requires that in the push handler, or it kills the app) → Andrei accepts on the lock screen → the app opens the WebSocket over Tailscale, sends `call.accept` and the call runs as today. Accepted on the Mac or missed: the app learns it on connect and ends the CallKit call; Crew also sends an alert push "missed call".
- **Messages and cards:** an alert push with the agent name and a short preview (like Telegram: the text passes through Apple), Crew's bird chirp as the sound (bundled in the app, silent in sleep mode), the badge = attention. Card notifications carry "Yes" and "Answer" (text field); the app gets a few seconds in the background to send the answer over Tailscale.
- **Push only when needed:** Crew pushes when no app or page of his is in the foreground on that agent, as the web page does with browser notifications today.
- Risk to check first in the build: time from VoIP push to a working WebSocket when the tunnel was idle (expected 1–3 s; the CallKit screen shows "connecting" meanwhile).

## 4. Server changes (Node, this repository)

- Device registry: `POST /api/devices` (APNs token, VoIP token, environment sandbox/production, app version), stored in `crew.sqlite`.
- APNs sender on `node:http2` and `node:crypto` (no new dependency), with a fake APNs in tests.
- Push policy: agent message, question card, ringing call, missed call; collapse ids per agent; badge.
- Native client authentication: today the page has no login and the WebSocket checks the browser origin. The app gets a device token issued when it is paired with Crew (or Tailscale identity headers from `tailscale serve`); decided in the build, written into ARCHITECTURE.md.
- The `/ws` protocol stays the same for the app; anything added goes into ARCHITECTURE.md section 13.

## 5. Building without a Mac on the server

claude-box is Linux; iOS apps build only on macOS with Xcode.

- **Xcode Cloud** (25 compute hours a month included in the Developer Program): every push to the branch `release` builds the app and puts it into TestFlight; the phone installs it automatically. Uses the private GitHub repository `AIA-devs/crew` (`origin`) and a one-time setup in Xcode on his Mac (about 15 minutes, with an agent guiding).
- **Optional, faster loop: his MacBook Air as a build host** (Remote Login over Tailscale, Xcode installed). Agents then build, run the simulator and look at screenshots themselves. Only while the Mac is awake.
- On claude-box: the Swift parts without UIKit (protocol client, models, audio segmenter) are compiled and unit-tested with the Linux Swift toolchain, so most errors are caught before a cloud build.
- TestFlight internal testing: no App Store review, builds live 90 days. No App Store release is needed.

## 6. What Andrei has to do

1. Join the Apple Developer Program as an individual: 99 USD a year, in the Apple Developer app on the iPhone; activation takes from minutes to a couple of days.
2. After that, about 15 minutes with an agent guiding: create an APNs key (`.p8`) and an App Store Connect API key, and hand them over through a secret request (never in chat).
3. Mac: install Xcode (free, about 15 GB) and do the one-time Xcode Cloud setup. Optional: turn on Remote Login for the agent build host.
4. iPhone: Tailscale (On Demand on) and TestFlight.
5. A private GitHub repository for Crew, if he agrees.

## 7. Milestones

M1 is split so that Andrei has the app on his phone before the paid account is active.

| | What | Status |
|---|---|---|
| M0 | Server: `devices` table, `device.register` and `presence` frames, APNs sender (HTTP/2, ES256 JWT), push policy (alerts for messages, cards and missed calls with the start of the text, badge, VoIP push on ring), presence sent by the web page. iOS: `ios/CrewKit` (models, frames, reducer, outbox with ack and resend, connection) tested on Linux against frames captured from a fake-mode server; `ios/Crew.xcodeproj` generated with XcodeGen; SwiftUI skeleton (agent list, chat, send) | Done 2026-12-01. The app target has not been compiled yet (no Mac here) |
| M1a | Free Apple ID build, installed from his Mac with Xcode: chats with replies to messages, Markdown, cards (Yes, options, free text, voice), voice messages, calls while the app is open (outgoing, incoming ring in the app, screen may lock mid-call; AVAudioEngine with Apple voice processing, energy VAD with the web's rules), agent sheet with sub-agents, light and dark theme, offline cache of the last messages. No entitlements, so a Personal Team can sign it | Done 2026-12-01; first TestFlight build 0.1.0 (1) the same night |
| M1b | After the paid account: push entitlements, alert notifications with Yes / Answer actions, badge, APNs key on the server, Xcode Cloud workflow to TestFlight | Prepared 2026-12-01: app side (token registration, QUESTION and MESSAGE actions answered in the background, tap opens the chat) switched on 2026-12-01 (team `KMW2MBWU83` and push entitlements in `ios/project.yml`); server `crew devices`, `crew push-test`, `scripts/install-apple-key.ts`, `deploy/crew-apns.conf.example`, `scripts/asc.ts`. Switch-on steps below. Done 2026-12-02: his iPhone registered, `crew push-test` delivered |
| M1c | Fixes from his first night (2026-12-02): pushes held back only while Crew is the active tab on the Mac or the app shows that chat; stale presence ignored after 30 s; the app closes its socket in the background; call audio restarts in place instead of rebuilding (the cause of "Another call or app took the audio"); `crew push-log`, `crew diag`. Native iPhone design (`design/v3-ios/`): list with pinned avatars, search, swipe and long-press actions, sleep mode; chat with tails, delivery ticks (server watermarks `deliveredUpTo`/`readUpTo`; hidden 2026-12-02 morning, switched on again the same day with the web), reply, context menu, unread divider, image and file attachments, card + answer sheet; agent page as a contact card with the list to discuss and name/character editing; native settings; restyled call screens | Built 2026-12-02, compiled by GitHub Actions (Xcode 26.3), released to TestFlight from `release` |
| M1d | Question cards on the lock screen (Andrei, 2026-12-02 15:01: «интерактивная карточка, как у такси»): open questions as one Live Activity with a counter `1 / 2`, answered with Yes or an option without opening the app; Dynamic Island; the card replaces the question notification on a phone that can show it, the notification stays the fallback. Server: push-to-start with a broadcast channel per card (`server/push/cards.ts`, ARCHITECTURE.md section 16), `crew push-test --card`. App: widget extension `CrewCards` (`ios/README.md`) | Built 2026-12-02 on a work branch, compiled by GitHub Actions. Needs before it works: Broadcast for push on the App ID `dev.aiadevs.crew`, the App ID `dev.aiadevs.crew.cards` for signing, a TestFlight build; then the first card is a check on his phone (do buttons work while locked, the "Allow" prompt) |
| M2 | Calls with the app closed or the phone locked: PushKit + CallKit, native audio (voice processing, VAD, streamed playback), AirPods, screen off | Native audio, AirPods and screen off came with M1a–M1c. PushKit + CallKit built 2026-12-06 after Andrei found that `crew call` never reached his iPhone: the app had no PushKit, so it never had a VoIP token and the server skipped every ring (now logged as `push-skipped`). An agent's ring shows the system call screen on a locked phone or a closed app (`ios/README.md`, "Calls with the app closed"); calls he starts, Recents and the Mac stay outside CallKit. Needs a TestFlight build; check on his phone: `crew devices` shows `voip …`, a `crew call` while locked rings, `crew push-log` shows `ring · 200 OK` and `voip-push`, `callkit-answer` |
| M3 | Voices, polish from daily use, RVN without Telegram | After M2 |
| — | Secret card (T3 `request_secret`, server since 2026-12-02): draw kind `secret` as a card with a secure field, send `secret.answer`, read `secret.result`; contract in `ARCHITECTURE.md` 13.2. Until then the app shows the card's `body.text` (where to enter it) and the push says which secret is needed | Not started |

The slow part is the round trip through his phone: agents cannot see the iPhone screen. Every build he installs is a check of something we could not compile or run here.

## 8. Andrei's answers (2026-12-01, call at 21:30)

1. Native Swift/SwiftUI: yes.
2. Apple Developer Program, 99 USD a year: yes, he pays; step-by-step guide in Russian: `docs/IPHONE-GUIDE-RU.md`.
3. Private repository `AIA-devs/crew` on GitHub (created, `main` pushed); Xcode Cloud builds; his Mac optional.
4. Notifications show the start of the message: yes.
5. No PWA. Instead the free Apple ID build first (M1a).

## 9. Switching push on after activation

1. Andrei: guide section 3 А and Б (APNs key, App Store Connect key, Key IDs, Team ID, Issuer ID).
2. Keys arrive through secret requests (file delivery); install each with `node --no-warnings scripts/install-apple-key.ts apns <keyId> <file>` and `… asc <keyId> <file>`.
3. Set the team and the entitlements in `ios/project.yml`, regenerate the project, push main (GitHub Actions checks the build). Done 2026-12-01.
4. Coordinator: install the drop-in from `deploy/crew-apns.conf.example` with the real ids, `systemctl --user daemon-reload`, restart crew.service; `crew devices` shows push on.
5. Andrei: guide section 3 В and Г (Xcode Cloud workflow, TestFlight install, allow notifications).
6. `crew devices` shows his iPhone with a production APNs token; `crew push-test` → 200 and he confirms the notification; then a card answered with Yes from the lock screen.

## 10. Branches and builds

- `main` on `AIA-devs/crew`: pushed at milestones; GitHub Actions (`.github/workflows/ios.yml`) compiles the app without signing on every push that changes `ios/`.
- `release`: Xcode Cloud archives it and puts the build into TestFlight (internal testing). A push to `release` starts the workflow «Internal TestFlight Build» by itself: Branch Changes on `release`, auto-cancel off, added 2026-12-02 13:04 UTC through the API (`PATCH /v1/ciWorkflows`); before that it started only by hand, runs 1–4 `startReason: MANUAL`. So after moving `release` do not run `scripts/asc.ts start`: it would build the same commit a second time. The Manual Start condition on `release` stays, so `scripts/asc.ts start` only rebuilds without a push. Follow a build with `scripts/asc.ts runs` and `builds`. Without an App Store Connect key (Vanya's agents), the result is on the commit in GitHub: status `Crew | Internal TestFlight Build` and check run `… | Archive - iOS` from the `xcode-cloud` app (`gh api repos/AIA-devs/crew/commits/release/status`). Moved to a checked `main` only at significant milestones (a slice Andrei should install). Andrei and Vanya both move it; the guide's section 4 has the rules. The commit `release` moves to carries the build's section in `CHANGELOG.md`: `Unreleased` renamed to `0.1.0 (<build>)` with the date (the file's header has the rules). Created 2026-12-01 at `64d0426`. A `PATCH` of a workflow's start conditions replaces all of them: send every condition that should stay, then read the workflow back.
- Since 2026-12-03 a push to `release` also starts "Mac TestFlight Build", the Mac app (`docs/MAC.md` section 7); its run takes the next build number.
- Watching a build: `CREW_ASC_KEY_ID=SDSMS57LFM CREW_ASC_ISSUER_ID=5a720110-1f7e-4ad8-a902-28c967920f1a node --no-warnings scripts/asc.ts builds` (key in `~/.config/crew/keys/`).

## 11. Native design decisions (taken 2026-12-02 by the track, Andrei asleep, on Claude Workers' word)

- His bubbles stay a soft tint (the web's `--me`; pale green since 2026-12-23, lavender before), not solid accent.
- Folders (Andrei, 2026-12-05, iPhone and Mac): a link to a folder opens in the file viewer as a tree, inside the workspace only (`ARCHITECTURE.md` section 13.6): a path bar ("Workspace" › the folders down to the one shown; a tap shows that folder), rows with a chevron, an icon, the name and a file's size; a tap on a folder opens it in place, a tap on a file pushes it, Back returns to the tree as it was; a long press has Copy Path and Show Only This Folder; pull to refresh. The navigation bar shows the folder's name and `display`, Done and a menu with Copy Path and Refresh; a file's menu has Show in Folder. The agent page's Files tile opens the agent's project folder full screen.
- Photos never set a bubble's width (Andrei, 2026-12-03, all platforms): the bubble is as wide as its text up to its one maximum, at least 300 points with a photo; one photo fills that width up to 340 points high and shows its middle when taller, several fill it two per row in tiles at most 170 high; a tap opens them whole (`PhotoLayout` in CrewKit, `PhotoGrid` in `AttachmentViews.swift`).
- Pinned chats are ordinary rows at the top of the list with a small pin, as on the web. Until 2026-12-02 14:54 up to three of them were big avatars above the list (mockup 01); Andrei: a pin only keeps the chat on top, nothing else.
- A card in the chat shows the recommendation and Yes; options, words and voice are in an answer sheet.
- Ticks (Andrei, 2026-12-02 call, as in messengers; the web shows the same): clock = not accepted yet, ✓ grey = Crew accepted, ✓✓ grey = delivered to the agent's thread, ✓✓ accent = the agent started on it.
- Not done yet: mute per agent (needs a server flag), answering secret requests in the app (read-only there), a camera option for attachments, the call in the Dynamic Island, and his own calls through CallKit (an agent's ring uses CallKit since 2026-12-06, M2). Question cards on the lock screen and in the Dynamic Island: M1d.
