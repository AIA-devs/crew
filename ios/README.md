# Crew for iPhone

Native SwiftUI app for Crew. Plan: `docs/IPHONE.md`. Install guide for Andrei (Russian): `docs/IPHONE-GUIDE-RU.md`. Setting up the app and push for another owner: `README.md`, step 8.

## Server address

No server is built in: every owner runs their own Crew. On launch the app takes the address saved in Settings (`UserDefaults` key `crew.serverURL`), else the server its offline cache was saved for (`SnapshotStore.lastServer()`, read whatever the cache version; this keeps an install that used the old built-in address connected after the update, and saves that address), else none: then it does not connect, the agent list says "No server yet" with "Open Settings", the connection banner is hidden and Settings opens by itself. An address is `ws://` or `wss://` with a host (`ServerAddress.parse`); the iPhone needs `wss://` through `tailscale serve`, e.g. `wss://<server>.<tailnet>.ts.net:8443/ws`. Saving a new address clears the cache and reconnects.

## Building your own

The TestFlight build is signed by Andrei's team. To sign your own: your team in `project.yml` (`DEVELOPMENT_TEAM`) and your bundle id in `Config/Crew.xcconfig` (`CREW_BUNDLE_ID`), then `xcodegen` and build in Xcode; on the server set `CREW_IOS_BUNDLE_ID` to that bundle id and use an APNs key of your team.

## Layout

- `Crew.xcodeproj` — generated from `project.yml`; open it in Xcode 26, pick a Team, press Run.
- `project.yml` — XcodeGen spec (app target `Crew`, iOS 17, Swift 5 language mode, local package `CrewKit`).
- `Config/Crew.xcconfig` — bundle id (`CREW_BUNDLE_ID`), version and build number. The team (`DEVELOPMENT_TEAM = KMW2MBWU83`, Andrei's paid account) and `CODE_SIGN_ENTITLEMENTS` are set in `project.yml`.
- `Config/Crew.entitlements` — `aps-environment: development` (an export to TestFlight turns it into `production`).
- `App/` — the SwiftUI app, kept thin (the logic is in CrewKit). A synchronized folder: new files in it are picked up by Xcode without regenerating.
  - `CrewModel.swift` — an `@Observable` wrapper around `CrewConnection`: state and outbox, the reply target per agent, drafts per agent, answers, presence and read marks, pins (`setPinned(_:agentId:)`), name and character (`setProfile(agentId:alias:persona:)`), the list to discuss (`removeAgendaItem(agentId:itemId:)`), sleep mode (`setSleep(_:)`), the offline cache (loaded at launch, saved 3 s after changes and when the app leaves the foreground), closing the socket in the background (see "Leaving the app" below).
  - `AgentListView.swift` — the navigation stack (`CrewRoute`: chat or agent page; the top route decides which chat is open for presence and read marks) and the agent list as the web at phone width: settings button, Crew logo, the "open questions" row, rows with avatar and status dot, name, time, preview, amber attention or grey unread counter. The system navigation bar is hidden; `SwipeBackEnabler` (in `CrewApp.swift`) keeps the swipe back.
  - `ChatView.swift` — the chat: header as the web ("‹ Crew", name and status line that open the agent page, `CallButton`, avatar), call bar, message list (scrolls to the bottom on open and on new messages while at the bottom, "New messages" button otherwise, jump to a quoted original with a flash), composer (reply bar and the recording row inside the field, round mic or send button beside it).
  - `MessageViews.swift` — day pills, text and voice bubbles (no visible time, as the web; swipe either way or long-press → Reply; Copy; the long-press menu shows the time), quote blocks, pending bubbles with the web's delivery labels ("waiting for connection…", "sending…", "delivered", "recognizing…", "not delivered · Retry"; the web has no read ticks), notices (amber T3 request with "Open in T3"), call rows (expand to the transcript, live timer and phase), typing indicator.
  - `QuestionCardView.swift` — the interactive question card as the web at phone width: question, context, recommendation with Yes, options and the "Voice" and "Type a reply" chips in a `FlowLayout`, the voice answer with the `questionId`, pending and failed states, collapsed "You answered …".
  - `AgentPanelView.swift` — the agent page, pushed from the chat as on the web: avatar, status, Call and Open in T3 tiles, sub-agents (a row opens its T3 link in Safari), "Completed · N", voice (shown only), model and context size.
  - `MarkdownView.swift` — renders CrewKit's Markdown blocks; `RichText.swift` — time texts (`TimeText`) and inline spans → `AttributedString` (`RichText`).
  - `Design/` — the native design system (see "Native design system" below): palette, typography, metrics, the theme setting, button styles and the shared views.
  - `Audio/`, `Call/` — voice messages and calls (`VoiceDraft` with `VoiceRecordingRow`, `CallButton`, `CallController`).
  - `AppDelegate.swift` — owns `CrewModel` and `PushCenter` (through `@UIApplicationDelegateAdaptor` in `CrewApp.swift`, so a background launch for a notification action has a model without any scene); the APNs token and registration failure callbacks.
  - `Push/PushCenter.swift` — notifications: categories, permission, actions, foreground banners (see "Push notifications" below).
  - `Assets.xcassets` — the 1024 px app icon, accent colour, `Brand/` (`crew-logo` with a dark variant, `crew-mark`) and `Agents/` (`<agentId>-avatar` and the call figure `<agentId>` with `-listening`, `-thinking`, `-speaking` poses), all rendered from `web/src/brand/art/*.svg` with Chromium at @2x and @3x on a transparent background. An agent without art shows initials.
- `CrewKit/` — Swift package, Foundation only, builds and is tested on Linux:
  - `Models.swift`, `MessageBody.swift`, `JSONValue.swift` — the types of ARCHITECTURE.md sections 13 and 17; message bodies stay raw JSON with typed accessors. `AgentView` carries `projectName` (falls back to `name`), `alias`, `persona`, `activity` (`AgentActivity`: `kind` `ActivityKind`, `at`, `label`), `agenda` (`[AgendaItem]`), `pinnedAt` (`isPinned`), `lastMessageAt`, `deliveredUpTo` and `readUpTo`; every one of them is optional on the wire, so an older server still decodes. `SleepState` (`since`, `by`, `byAndrei`).
  - `Frames.swift` — `ServerFrame` (decoded by `t`, unknown types become `.unknown`; `speechRate` of the snapshot and the `settings` frame clamped to 1.0–2.0, anything else → 1; the snapshot's `sleep` and the `sleep` frame) and `ClientFrame` (including `device.register`, `presence`, `call.hearing`, `settings.speechRate`, `agent.profile`, `agenda.done`, `agent.pin` and `sleep.set`).
  - `CrewState.swift` — pure reducer: `apply(_ frame:)`; `speechRate` follows the snapshot and the `settings` frame; `sleep` follows the snapshot and the `sleep` frame; `agents` are kept in list order (sorted again after every snapshot and `agent` frame).
  - `AgentList.swift` — section 17.1: `AgentOrder.sorted(_:)` (pinned first, newest `pinnedAt` first; then newest `lastMessageAt`, none last; ties keep the given order, as the server), `AgentListSections.of(_:maxPinned:)` (at most 3 pinned agents as big avatars, the rest as rows), `AgentStatusLine.of(_:call:)` (tone, text and activity kind: "In a call", "Needs you · 2 questions", "Searching the web", "Working · 1 sub-agent", "Refreshing memory", "Error", "Idle"), `AgentProfileText` (trim, fold spaces in the name, limits 32 and 1500), `CrewState.listSections`, `statusLine(agentId:)`, `isAsleep`.
  - `Ticks.swift` — `TickState` (`pending`, `notDelivered`, `sent`, `delivered`, `read`): `OutboxItem.tick` (clock until acked, then ✓; `notDelivered` after 45 s or a rejection) and `CrewState.tick(for: Message)` from the agent's `deliveredUpTo` / `readUpTo` (`nil` for messages without ticks: the agent's, notices, call words, open cards, cards closed in the chat; an older server without watermarks gives ✓ to everything it holds).
  - `Outbox.swift` — section 13.1 delivery: `clientId` per input, resend after reconnect until acked, "not delivered" after 45 s; `Liveness` (dead after 60 s of silence) and `Backoff`.
  - `Presentation.swift` — agent rows (status dot, preview, counter, ringing and call timer, `pinned`, `status: AgentStatusLine`, `agendaCount`), chat items, initials.
  - `Reply.swift` — `ReplyRef` (the quote of a text message: plain text, at most 280 characters, as the server makes it), `Message.replyTo`, reply targets per agent (cleared when a send carries them), composer drafts per agent.
  - `MarkdownParser.swift` — the web's Markdown subset as blocks (paragraphs, headings, code, quotes, rules, nested lists, tables) and inline spans (bold, italics, strike, code, links, bare URLs).
  - `Timeline.swift` — the chat timeline: day pills ("Today", "Yesterday", "November 28"), messages without call texts, pending bubbles, the typing rule of the web, list times and durations, pending bubble status.
  - `QuestionCardModel.swift` — question card state: options without duplicates of Yes, picked answer, pending and failed texts, "You answered …".
  - `CallPresentation.swift` — call rows (title, status or duration, reason, phase, alignment), the voice bubble wave.
  - `AgentPanel.swift` — sub-agent tones and labels, "needs you" matching, model and context labels, header status line.
  - `SnapshotStore.swift` — offline cache: agents, voices, sleep mode and the last 200 messages per agent as JSON in Application Support, ignored when it was saved for another server.
  - `CrewConnection.swift` — actor over a `WebSocketTransport`: reconnects with backoff, answers `ping`, resends the outbox, replays `device.register` and `presence` on every connect, pairs `call.audio` headers with their binary frames; `setAPNsToken` puts the token into `device.register` (sent at once and on every connect); `waitForAck(clientId:timeout:)` returns when the server acks or rejects the frame, when it settles, or at the timeout; `diag` sends a `diag` frame; `suspend(timeout:)` sends `presence visible: false`, waits until the transport has written it (at most `timeout`), closes the socket and does not reconnect until `resume()`, which reconnects and replays `device.register` and the last `presence`; `setProfile(agentId:alias:persona:)`, `removeAgendaItem(agentId:itemId:)`, `setPinned(agentId:pinned:)` and `setSleep(_:)` send the section 17.2 frames (no `clientId`, no ack, nothing queued offline; they return `false` when the socket is closed; the confirmation is the server's `agent` or `sleep` frame).
  - `SocketLifecycle.swift` — when the app may close its socket in the background: `backgroundAction(callActive:ringing:handlingNotification:)` (keep it for a call, a ring or a notification action, otherwise close after presence) and the bookkeeping of the background phase, running notification actions and whether the socket is already parked.
  - `Push.swift` — the push payload (`agentId`, `questionId`, `callId`; `aps.thread-id` as a fallback for the agent), notification actions → intents (answer, send, open chat), the foreground banner rule, the token as lower-case hex.
  - `Transport.swift` — `URLSessionWebSocketTransport` (no default URL).
  - `ServerAddress.swift` — which server the app connects to: `parse` (a `ws`/`wss` URL with a host), `resolve(stored:cachedServer:)` (Settings first, then the cached server, then none), `unset` (the URL a connection holds while it has no server; it is never started).
  - `Tests/CrewKitTests/Fixtures/` — frames captured from a real Crew server in fake mode; `Scripts/capture-fixtures.mjs` captures them again. `snapshot-v17.json`, `agent-v17.json`, `sleep-on.json` and `sleep-off.json` are written by hand from ARCHITECTURE.md section 17 and the `deliveredUpTo` / `readUpTo` watermarks (not captured yet).

## Native design system

`App/Design/` holds the native look of `design/v3-ios/DIRECTION.md` (mockups `design/v3-ios/out/*.png`, sizes and colours in `design/v3-ios/build.mjs` and `styles.css`). Screens use these instead of their own colours, fonts or sizes. Text is SF Pro with Dynamic Type (no bundled fonts).

- `Palette` (`Palette.swift`): light and dark tokens from the direction. Canvas and surfaces: `canvas`, `surface`, `cell`, `muted`, `separator`, `pressed`. Text: `text`, `text2`, `text3`. Accent: `accent` (#5b5bd6 / #7b7bef), `accentSoft`, `accentText`, `onAccent`. Bubbles: `me` (his soft lavender), `agent` (surface), `metaMe` (time in his bubble), `tick`, `wave`, `quote`, `unreadDivider`. Status: `wait`, `waitSoft`, `work`, `workSoft`, `quiet`, `refresh`, `urgent`, `urgentSoft`. Glass and overlays: `glass`, `glassSolid`, `glassHighlight`, `glassEdge`, `glassShadow`, `sheet`, `sheetCell`, `menu`, `scrim`, `cardShadow`, `switchOff`. Calls: `callAnswer`, `callEnd`. Mappings: `Palette.dot(StatusDot)`, `Palette.status(AgentStatusLine.Tone)` (dots), `Palette.statusText(_:)` (status text; idle is `text2`), `Palette.tone(SubTone)`, `Palette.toneSoft(SubTone)`. `Color.hex(_:_:)` and `Color.crew(light:dark:)` for one-offs.
- Typography (`Typography.swift`): `TextRole` → Dynamic Type style. `largeTitle` (34 bold: list, Settings), `title` (28 bold: agent page name), `sheetTitle` (22 bold: answer sheet question), `cardTitle` (20 semibold: card question), `headline` (17 semibold: row names, Yes), `body` (17: bubbles, cells, composer), `bodyEmphasized`, `callout` (16: recommendation), `subheadline` (15: previews, list subtitle, card context), `navTitle` (15 semibold: chat header name), `footnote` (13: notices, pin names), `footnoteEmphasized` (13 semibold: unread divider, quote author), `caption` (12: status lines, day headers), `meta` (11: time inside bubbles), `tag` (11 bold, upper case, tracked: QUESTION, URGENT, RECOMMENDED), `sectionHeader` (13, upper case: TO DISCUSS), `mono`. Use `.font(.crew(.body))` or `.textRole(.tag)` (font, tracking and case together).
- Metrics (`Metrics.swift`): `Spacing` (`xxs` 2 … `xxl` 32, `gutter` 16, `bubbleGap` 3, `bubbleGroupGap` 12, `bubbleSideInset` 64, `sectionGap` 28, `listSeparatorInset` 84, `groupedSeparatorInset` 58), `Radius` (`bubble` 19, `card` 24, `section` 26, `tile` 18, `recommendation` 18, `sheet` 40, `menu` 26, `notification` 26, `photo` 16, `quote` 9, `tag` 6, `settingsIcon` 8), `AvatarSize` (`island` 24, `header` 36, `sheet` 38, `notification` 40, `row` 56, `pin` 80, `profile` 96), `Metrics` (`glassButton` 44, `composerHeight` 46, `searchHeight` 48, `listRowHeight` 84, `pinWidth` 120, `yesButtonHeight` 46, `sheetButtonHeight` 56, `sheetRowHeight` 50, `tileHeight` 64, `groupedRowMinHeight` 52, `settingsIcon` 30, `subStateIcon` 30, `callButton` 72, `bubbleMaxWidth` 292, `cardSideInset` 12).
- `AgentAvatar(agentId:name:size:dot:ring:)` (`AgentAvatar.swift`): the Flock art `<agentId>-avatar` from `Assets.xcassets/Agents`, otherwise initials of `name` on a grey gradient (`InitialsFace`); `dot: StatusDot?` draws the status dot at 45° on the edge as in the mockups (diameter `max(10, 0.24 × size)`, ring `max(2, 0.045 × size)` in `ring`, default `Palette.canvas`: pass the colour behind the avatar). `StatusDotView(dot:size:ring:ringColor:)` for a dot alone. `AgentArt.avatar(_:)` and `AgentArt.figure(_:state:)` look up the images (call figures: `<agentId>` with `-listening`, `-thinking`, `-speaking`).
- `StatusLabel(line:style:role:)` (`StatusLabel.swift`): renders `AgentStatusLine` (`model.state.statusLine(agentId:)` or `AgentRow.status`). Styles: `.tinted` (text in the status colour: chat header, pin status), `.dot` (coloured dot and grey text: agent page), `.typing` (accent typing dots and accent text while the agent's own turn runs, otherwise tinted: list rows). `TypingDots(color:size:spacing:)` alone (typing row, pin bubble); both respect Reduce Motion.
- `TickView(state:tint:readTint:)` (`TickView.swift`): `TickState` from CrewKit → clock (`pending`), red exclamation (`notDelivered`), ✓ grey (`sent`), ✓✓ grey (`delivered`), ✓✓ accent (`read`); scales with Dynamic Type; drawn with `TickShape(double:)` from the mockup paths. Get the state with `model.state.tick(for: message)` (returns `nil` when a message carries no ticks) or `item.tick` for a pending outbox item.
- `GlassCapsule(interactive:tint:) { … }`, `.glassCapsule(interactive:tint:)` and `.glassSurface(_ shape:interactive:tint:)` (`GlassCapsule.swift`): Liquid Glass (`.glassEffect`, iOS 26) for the control layer only (top buttons, chat header capsule, search field, composer, call buttons); `.ultraThinMaterial` with a hairline and shadow before iOS 26, a solid fill with Reduce Transparency. Give it the content's frame first (a 44 × 44 frame makes a circle).
- `BadgeView(count:kind:large:ring:)` (`BadgeView.swift`): `BadgeKind.attention` (amber: needs you), `.unread` (accent), `.urgent`, `.muted`; `large` is the 24 pt badge on a pinned avatar, `ring` the canvas ring around it; "99+" above 99; `BadgeView.kind(for: AgentRow)`.
- `SectionCard(title:detail:footer:background:) { … }` (`SectionCard.swift`): an inset grouped card (radius 26, `Palette.cell`) with the upper case header "TITLE · detail" and a footer; `SectionRow(minHeight:) { … }` for a row and `SectionDivider(inset:)` between rows (inset 58 after an icon tile).
- `Modifiers.swift`: `cardShadow()`, `hairline(_:color:)`, `barBackground()`, button styles `PressScale(scale:)` and `DimOnPress()`. `Theme.swift`: `CrewTheme` (Auto, Light, Dark in `crew.theme`).

Rules for screens: the glass is for controls; bubbles, cards and lists stay solid. iOS 26 APIs only behind `if #available(iOS 26, *)`. List order, pins, status lines and ticks come from CrewKit (`state.listSections`, `AgentRow`, `statusLine(agentId:)`, `tick(for:)`), never computed in a view. The model sends section 17 frames with `setPinned(_:agentId:)`, `setProfile(agentId:alias:persona:)`, `removeAgendaItem(agentId:itemId:)` and `setSleep(_:)`; `model.state.sleep` is the sleep mode.

## What M1a covers

The build Andrei installs from his Mac with a free Apple ID (Personal Team): no entitlements, no push, no iCloud.

- Agent list as in the design: status dots (amber waiting, green working or in a call, grey idle, violet refreshing, red error), the open question as the preview, amber attention or grey unread counters, call timer and ringing reason.
- Chat: day pills, Markdown in the agent's bubbles, voice-message bubbles (mic badge and transcript), call rows, notices, the typing indicator, pending sends with "not delivered · Retry".
- Replies: swipe a text or voice bubble (either direction) or long-press → Reply; the composer shows the target; `send` and `voice.message` carry `replyTo`; the quote in the sent bubble scrolls to the original and flashes it. Target and draft are kept per agent.
- Question cards: Yes, options, an answer in words or by voice, pending until the ack and the server's update, then "You answered …".
- Agent sheet: sub-agents, completed ones, voice, model and context size.
- Offline cache: the list and the last messages show at launch before the connection is up.
- Voice messages and outgoing calls while the app is open (`Audio/`, `Call/`).

Not compiled on claude-box: the app target needs Xcode. CrewKit holds the logic and is tested on Linux.

## Tests on Linux

```sh
source ~/.local/share/swiftly/env.sh
cd ios/CrewKit
swift test
```

Fresh fixtures (from the repository root; starts a fake-mode server on a free port with a temporary `CREW_HOME`, about 30 s because it waits for a `ping`):

```sh
node ios/CrewKit/Scripts/capture-fixtures.mjs
```

Live round trip against a fake-mode server:

```sh
node ios/CrewKit/Scripts/capture-fixtures.mjs --serve
CREW_LIVE_URL=ws://127.0.0.1:<port>/ws LD_LIBRARY_PATH=~/.local/share/curl-ws/lib swift test --filter Live
```

The Linux `URLSessionWebSocketTask` needs a libcurl with WebSocket support. Ubuntu 24.04's libcurl 8.5 has none ("WebSockets not supported by libcurl"), so the live tests load the curl 8.11.1 build in `~/.local/share/curl-ws` (plain `ws://` only, no TLS). On iOS the transport uses Apple's own implementation.

## Regenerate the Xcode project

```sh
cd ios
xcodegen generate
```

`xcodegen` (2.49.0, built from source with the Linux Swift toolchain) is in `~/.local/bin` on claude-box. Commit `project.yml` and `Crew.xcodeproj` together.

## Audio and calls

- `CrewKit/Sources/CrewKit/Audio/` (Linux-tested, `Audio*Tests`) holds the web's call audio rules: `Downsampler` (hardware rate to 16 kHz frames of 512 samples), `EnergyDetector`, `Segmenter` and `SpeechPipeline` (start ≥ 0.5, stop < 0.35, 250 ms of speech, 1.1 s redemption, 400 ms pad, 0.8 and 250 ms while guarded against echo, cut at 60 s; energy detector only, no Silero; the first speech frame is `speechMaybe`, a misfire `speechGone`), `EchoGuardState`, `Wav` (16 kHz mono 16-bit utterances, the server's 24 kHz chunks, joining phrases), `Resampler`, `PlaybackQueue` (`seq` order, chunks back to back, durations divided by the speech rate, the intro's hold, ducking to 15%), `SpeechRate` (clamp, slider steps, "1.5×" labels), `CallCapture` (frames to utterances, levels, `call.diag` events), `CallMachine` (`web/src/callSession.ts` as a pure state machine that returns effects: duck on possible speech while the agent plays, `call.bargein` and stop when it is confirmed over the agent, `call.hearing` when it is confirmed while nothing plays, the intro when Andrei calls), `Tones` (ringtone, end tone, the call intro: 1 s of 425 Hz ringback and a pick-up click at 1.15 s) and `CallAudioRecovery` (`AudioRecovery`: engine and route notifications settle for 0.35 s, at most 1.5 s, then a stopped engine is restarted in place; 3 restarts within 10 s escalate to a rebuild, then to a rebuild without voice processing, then give up; `AudioInterruption`: the card only after 3 s, resume when the interruption ends or the app becomes active; `AudioFailure`: four-char error codes, "another app holds the audio" vs "unavailable"). `AudioDetectionTests` is the port of the segmenter, energy, downsampler, echo guard and energy pipeline cases of `test/call-audio.test.ts`.
- `App/Audio/`: `AudioSession` (`.playAndRecord`, `.voiceChat`, speaker, Bluetooth), `CallAudioEngine` (`AVAudioEngine` with voice processing, which is Apple's echo cancellation; the input tap feeds `CallCapture`; an `AVAudioPlayerNode` plays the decoded `call.audio` chunks through an `AVAudioUnitTimePitch` at `speechRate` (pitch kept, bypassed at 1.0) and a mixer that ducks to 15%; a second player node plays the call intro straight to the main mixer, counts as sound for the echo guard and holds the agent's audio for 1.35 s). One engine per call: voice processing is enabled once, before the formats are read; the input tap takes the node's current format. After `AVAudioEngineConfigurationChange`, a route change, a media services reset, becoming active or a stopped engine seen by the 250 ms tick, `AudioRecovery` decides: keep, restart the same engine (tap reinstalled, voice processing untouched), rebuild, or give up (`unavailable`). The first build failed 2026-12-01 because every route change rebuilt the engine and toggled voice processing off and on, which stopped the new engine again until the 5-restart guard showed "Another call or app took the audio". An interruption stops playback and waits; the card shows after 3 s; the end of the interruption (with or without `shouldResume`) or the app becoming active reactivates the session and restarts the engine; `AudioDecoding` (WAV through CrewKit, MP3 through `AVAudioFile` and `AVAudioConverter`), `TonePlayer`, `VoiceRecorder` (AAC `.m4a`, sent as `audio/mp4`) and `VoiceDraft` (recording state shared by the round mic button and the recording row).
- `SettingsView`: Theme (Auto, Light, Dark, kept in `crew.theme`), "Speech speed" under Calls, a slider from 1.0× to 2.0× in steps of 0.1 with the value shown; 150 ms after the last step it sends `settings.speechRate`, and the value comes back with the `settings` frame. No sample button yet (the app has no voice previews).
- `App/Call/`: `CallController` (`model.calls`, drives `CallMachine` and the audio), `CallScreen`, `IncomingCallView` (ringtone, Accept, Decline, Message), `CallBar` (green bar at the top while the call is minimised), `CallButton(agentId:)` and `CallOverlay`, added at the root in `CrewApp.swift`. "Chat", "Type in chat" and "Message" set `model.calls.chatRequest` to the agent whose chat should open.
- Call diagnostics (`call.diag`, logged by the server as `call-diag`): `mic-open` (rate, voice processing, input and output formats, session category, mode, options, hardware rate, IO buffer, channels, route), `audio-session-failed` and `audio-session-note`, `vp-failed`, `engine-start-failed`, `mic-failed` (with the error's domain and code), `audio-change` (a settled burst that needed nothing), `audio-recover`, `audio-restarted`, `audio-restart-failed` (`held=true` when another app or call holds the audio: the engine then waits like an interruption instead of escalating), `audio-gave-up`, `media-lost`, `interruption-began` (reason), `interruption-ended`, `interruption-card`, `interruption-resumed`, `interruption-resume-failed`, `speaker-failed`.
- `Config/Info.plist` holds only `UIBackgroundModes: audio` (Xcode merges it with the generated keys), so a call keeps running when the screen locks. Calls start and ring only while the app is open; calls with the app closed are M2 (PushKit, CallKit).

## Push notifications (M1b)

On since 2026-12-01: the project is signed by Andrei's paid team `KMW2MBWU83` with `Config/Crew.entitlements` (push). A build signed by a free Personal Team no longer works; if iOS refuses to register the app for push, it sends one `diag` frame (`event: "apns-register-failed"`, logged by the server as `client-diag`) and carries on.

- `AppDelegate` makes `PushCenter` the `UNUserNotificationCenter` delegate at launch and registers the categories: `QUESTION` with "Yes" (`answer` with `value: "yes"`) and "Answer" (text field, button "Send", placeholder "Your answer"); `MESSAGE` with "Reply" (text field; a plain `send` to that agent). The actions run in the background without opening the app.
- After the first open connection of each launch the app requests alert, badge and sound permission (iOS asks once) and, when granted, registers for remote notifications. The token goes into `device.register` at once and on every reconnect. `env` is `sandbox` in Debug builds and `production` in Release builds (TestFlight).
- An action: `PushCenter` starts the model if no scene did (presence `visible: false` unless the app is active), holds a background task, reopens a parked socket, sends the frame through the outbox and waits for the ack; after 10 s without one on an open socket it reconnects (a socket that died while the app was suspended) and waits up to 15 s more; then, if the app is in the background, it parks the socket again and ends the background task.
- A tap on a notification (message, card or missed call) opens that agent's chat through `model.calls.chatRequest`.
- In the foreground: nothing is shown while the app is active with that agent's chat open (the badge still updates), otherwise a banner with sound. The server already skips message and card alerts while any client reports `presence.visible`.

## Leaving the app

The server skips alerts while any socket's last `presence` is `visible: true`, and a suspended app cannot send anything. So:

- Inactive (Control Center, the notification shade, a system alert, the app switcher): `presence visible: false`, the socket stays.
- Background (including a locked screen) with no call and no ring: under a background task the app sends `presence visible: false`, waits until it is written (at most 3 s), closes the WebSocket so the server drops the socket and its presence at once, and does not reconnect while in the background. Becoming active reconnects with `device.register` and `presence visible: true`.
- Background during a call or a ring: the socket stays (`UIBackgroundModes: audio`), only `presence visible: false` is sent; the socket is closed as above once the call or ring ends.
- A notification action in the background reopens the socket with `visible: false` and closes it again after the ack wait.

## Not done yet

- Calls with the app closed or the phone locked (PushKit, CallKit): M2.
- Changing an agent's voice from the app (the agent sheet shows it only).
- Offline cache of the outbox across app restarts (an unsent message is lost if the app is killed).
- Authentication of the native client (the server accepts it without an `Origin` header for now).
