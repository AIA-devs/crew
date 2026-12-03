# Crew for the Mac

Written 2026-12-03 (Andrei's call at 01:40: «сразу сделать» the Mac app, then tell him what to do on the Apple side).

## 1. What it is

The Mac app is the iPhone app built with Mac Catalyst: the same target `Crew`, the same code, the same bundle id `dev.aiadevs.crew`. Everything the iPhone app does works on the Mac from the same code: chats, Markdown, voice messages, calls with voice, question and secret cards, "Waiting for you", the server file viewer, reminders and the list to discuss, memory, pins, sleep mode, Settings. What the Mac adds or does differently is in sections 3–5.

App Store Connect keeps one app record, "AIA Crew", with two platforms: iOS and macOS (added 2026-12-03 through the API, `POST /v1/appStoreVersions` with `platform: MAC_OS`). One purchase covers both (universal purchase); TestFlight lists the iPhone and the Mac builds separately.

## 2. Why Mac Catalyst

| | Mac Catalyst (chosen) | A separate macOS SwiftUI target |
|---|---|---|
| Code shared with the iPhone | All of it: about 15 000 lines of SwiftUI and UIKit compile as they are | CrewKit and some views; every UIKit use (25 files), `AVAudioSession` (no such thing on macOS) and the call audio rewritten with `#if` |
| Time to a working app with calls | Hours | Days, checked only by the compiler (no Mac here) |
| Look | iPad idiom scaled to 77 %: the iPhone design comes out at Mac sizes (body 17 pt → 13 pt), Mac window, menus, shortcuts, scroll bars, context menus on right-click | Native AppKit controls |

Messages for Mac is a Catalyst app, the closest model for Crew. The Mac idiom ("Optimize Interface for Mac") would give AppKit-style controls but renders text at Mac sizes while the about 400 fixed sizes in the views stay iPhone-sized, so it needs a metrics pass first; that is a possible later step.

## 3. The window

- One window (`UIApplicationSupportsMultipleScenes` off, "New Window" removed): a `NavigationSplitView` with the chat list in the sidebar and the selected chat or "Waiting for you" on the right. The agent page is a 340-point column on the right of the chat inside the chat pane (`MacPageColumn` in `MacWindow.swift`), without a toolbar of its own; it replaced the system inspector, whose column made the chat jump to its new width before it slid in (Andrei, 2026-12-03). Opening builds the page first and then widens the column over 0.3 s while the chat narrows in the same frames; the bubbles take the width they will have at the end once (at the start of opening, at the end of closing), so the chat does not re-wrap on every frame, and a chat at its bottom stays there. The last three chats stay alive in the pane (`MacChatDeck`): the hidden ones do not mark messages read, take the focus or receive dropped files, and going back to one of them skips building it again. Title bar hidden; minimum size 860 × 560, first launch 1240 × 820 (iPad points, about 662 × 431 and 955 × 631 Mac points).
- Sidebar (changed 2026-12-03 after Andrei's first look on his Mac): the Crew logo and the summary line at the top, under them the search field with the sleep and Settings buttons, then "Waiting for you" and the chats; the connection banner under the header. No navigation bar.
- Chat: a header bar across the chat (avatar, name and status, which open the agent page; on the right the call button and the agent page button), the call strip under it while a call is minimised (name, timer, phase, mute, end, open the call screen), as on the web page. The call strip also shows over "Waiting for you" and the empty detail, never in the sidebar.
- Message bubbles are at most half the chat's width (at least 400 points while the window allows; `BubbleWidth` in CrewKit); a photo fills its bubble's width as on the iPhone (`docs/IPHONE.md` section 11), question and secret cards at most 640 points, "Waiting for you" is a column of at most 780.
- Composer: Return sends, ⇧Return or ⌥Return is a new line, Esc drops the reply target. Return goes through key commands with priority over the text system (`MacComposerTextView.keyCommands`): in the first build the text view's `pressesBegan` never saw Return on macOS 26, so it inserted a new line. The CI screenshot job types into the composer to check it (section 6). Files and pictures dragged from Finder onto a chat become attachments; ⌘V pastes a picture. Reply is in the right-click menu (no swipe on the Mac).
- Calls: as on the iPhone, without the Speaker button (macOS picks the output). The call screen and an incoming call take the chat pane's place, between the sidebar and the agent page, which both stay in view and usable, as on the web page (Andrei, 2026-12-03, on Mac build 12: the call covered the whole window). Opening the call screen selects that agent's chat; choosing another chat or "Waiting for you" minimises the call to the strip. On the iPhone both stay full screen. The microphone and notification links open the right panes of System Settings.

| Command | Menu | Keys |
|---|---|---|
| Settings… | Crew | ⌘, |
| Attach File… | File | ⇧⌘A |
| Find… (the sidebar search) | Edit | ⌘F |
| Show or hide the sidebar | View | ⌃⌘S |
| Show or hide the agent page | View | ⌘I |
| Waiting for You | Chats | ⌘0 |
| Chats 1–9 in sidebar order | Chats | ⌘1 … ⌘9 |
| Next and previous chat | Chats | ⌃Tab, ⌃⇧Tab |
| Call the agent (or show, answer, join the call) | Call | ⇧⌘C |
| End Call | Call | ⇧⌘H |

Code: `ios/App/MacWindow.swift` (split view, `MacRouter`, window size, `MacCallPane`: the call over the chat pane), `MacCommands.swift` (menus), `MacComposer.swift` (the composer's text view with the Mac keys and drops), `Mac/MacChrome.swift` (sidebar header, search field, chat header, call strip), `Mac/MacLayout.swift` (the width caps).

## 4. Behaving like the Crew tab on the Mac

The Mac app replaces the Crew web page on the Mac, so the server sees it as one (`ARCHITECTURE.md` sections 13 and 16):

- It never sends `device.register` and does not register for APNs (the Mac build has no push entitlement). Its socket is a `web` client: while the app is shown and used, phone pushes for every agent are held back, as with the web tab.
- Presence as the web page: `visible` = the window is not in the background (minimised or hidden) and he used the app within the last 10 minutes (click, scroll, mouse move, typing, the window coming forward); otherwise `visible: false` with `why: "hidden"` or `"idle"`.
- The socket stays open when the app is not in front (macOS does not suspend apps), so chats stay live and an agent's call rings.
- Notifications come from the socket, posted by the app itself (`UNUserNotificationCenter`, local): new agent messages, questions, secret requests, "needs T3", an incoming call, a missed call, with the same title and text as the iPhone push and the bird chirp; quiet in sleep mode except calls; not while the app is in front with that chat open. Yes, Answer and Reply work from the notification, a click opens the chat. A question answered anywhere loses its notification.
- The Dock badge is the iPhone badge (`agentBadge`: attention plus unread).
- When the app is quit, the Mac gets nothing (like a closed tab) and pushes go to the phone.

Code: `ios/App/Mac/DeskSession.swift`, `Mac/DeskInput.swift`; the rules in CrewKit (`Desk.swift`, `DeskAlerts.swift`) with Linux tests in `PushTests.swift` and `SuspendTests.swift`.

## 5. Not on the Mac

Question cards on the lock screen (ActivityKit does not exist in Mac Catalyst), the notification content extension (its card on a long press), APNs pushes when the app is closed, the Speaker button, swipe back and swipe to reply. Calls with the app closed are M2 for both.

## 6. Build and checks

- `ios/project.yml`: `SUPPORTS_MACCATALYST: YES`, `DERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER: NO`, and for the Mac only (`[sdk=macosx*]`): `TARGETED_DEVICE_FAMILY` 2 (iPad idiom), `CODE_SIGN_ENTITLEMENTS` `Config/CrewMac.entitlements` (App Sandbox, network client, microphone, user-selected files, Downloads), `INFOPLIST_FILE` `Config/CrewMac-Info.plist` (the `crew` URL scheme, audio document types, one window), `CODE_SIGN_IDENTITY` Apple Development, no generated scene manifest. `CrewCards` and `CrewNotification` are embedded on the iPhone only (`platformFilter: iOS`); their code and `CardCenter` are under `#if !targetEnvironment(macCatalyst)`. Mac-only code is under `#if targetEnvironment(macCatalyst)`.
- Icon: `AppIcon.appiconset` has the macOS sizes (16–512 @1x and @2x), the iOS icon on the macOS rounded square with its shadow.
- GitHub Actions (`.github/workflows/ios.yml`): every run builds the iPhone app and then the Mac app, unsigned. Runs are grouped per branch, so a run on one branch no longer cancels another branch's run.
- Screenshots without a Mac: `gh workflow run ios.yml --ref <branch> -f mac_snapshot=true` also runs the job `mac-snapshot` on a macOS 26 runner (the Liquid Glass look Andrei sees; macOS 15 draws the bars differently): it builds the Mac app signed ad hoc (sandbox on), starts a fake-mode server with `ios/Scripts/snapshot-agents.json`, seeds it with `ios/Scripts/seed-snapshot.mjs` (Markdown and code, a long report, Andrei's photos (a tall screenshot with a long caption, a chart with a short one, two photos without text), a voice message, an open and an urgent question, a secret card, a missed call, a running turn, unread counts, an item to discuss), runs `ios/Scripts/mac-snapshot.sh` (CI only: it changes the display, the Dock and the appearance) and uploads the artifact `mac-snapshot`: window and full-screen PNGs of the list, "Waiting for you", three chats and the answer sheet, light and dark at 1280 × 860; then a call started from a chat, the call screen, the call strip after minimising and the agent page, at 1470 × 920 dark (a MacBook Air screen), 1280 × 860 and 900 × 600 light (Mac points), with the name and character sheet opened from the agent page, the call screen opened again from the strip beside the agent page (`*-call-beside-page-*`), at 1470 × 920 also another chat chosen during the call (`07-wide-call-other-chat-*`: the call goes to the strip) and the call opened again (`07-wide-call-back-*`), and after hanging up an incoming call from HeartBit over the chat pane (`*-incoming-*`, then declined); then it types "Return sends", ⇧Return and a second line into a chat's composer with real key events and presses Return (`10-wide-keys-*` dark and `11-default-keys-*` light, after `*-photos-*`: the Chats chat with Andrei's photos, each filling its bubble's width; one message of two lines must be in the chat and the field empty); the accessibility trees and the app, server and build logs. `gh run download <id> -n mac-snapshot -D <dir>`. Seeding a local fake server: `node ios/Scripts/seed-snapshot.mjs --url http://127.0.0.1:<port> --home <CREW_HOME>`.
- Chat switch timing without a Mac: `gh workflow run ios.yml --ref <branch> -f perf=true -f perf_before=<commit>` runs the job `perf` instead of the builds (macOS 26 runner, about 25 minutes; macOS minutes are scarce, so one run compares two commits). An empty `perf_before` measures only the branch, on the Mac only (about 12 minutes); `-f perf_runner=macos-15` when macOS 26 runners are busy (on 2026-12-03 a run waited in the queue for 14 minutes). It builds the branch and `perf_before` (which must contain the probe) in Release with `CREW_PERF` for the Mac and the iPhone simulator, seeds a fake server with about 200 messages per agent (`seed-snapshot.mjs --history 200`; `--busy <seconds>` keeps every agent working), and runs `ios/Scripts/perf-switch.sh` (CI only: it moves the mouse and reinstalls the simulator app): on the Mac it clicks sidebar rows with real mouse events (plain, while agents are busy, with the agent page open; for the branch also with one kept chat instead of three, `-crewKeepChats 1`, and with the system inspector, `-crewAgentPane inspector`), opens and closes the agent page by clicking the agent name in the header (⌘I would reach a focused composer as Italic) while it films the screen (`mac-after-default-open.mov`, `-close.mov`, `-inspector-*.mov` and stills; ffmpeg frame by frame shows how the page moves) and then lets the app switch by itself while `sample` profiles it; in the simulator the app switches by itself. `ios/App/Perf/SwitchProbe.swift` exists only with `CREW_PERF` (never in TestFlight builds) and prints one `CREWPERF` JSON line per switch: click to the first frame after the new chat appeared, main-thread stalls over 25 ms in the next 1.5 s, chat and bubble body counts, time in rows and Markdown. `ios/Scripts/perf-report.mjs` writes the table into the run summary; the artifacts `perf-mac` and `perf-all` have the logs, the films, the profiles and `perf-trials.json`.

## 7. TestFlight

Every push to `release` starts two Xcode Cloud workflows: "Internal TestFlight Build" (iOS, as before) and "Mac TestFlight Build" (id `9389f038-c248-4249-ade2-2e4912bc5186`, created 2026-12-03 through the API: action "Archive - macOS", scheme `Crew`, internal testing only, Branch Changes and Manual Start on `release`, Xcode "Latest Release"). The macOS archive could not be added to the iOS workflow through the API: its TestFlight post-action is not exposed and Apple refuses any change of its actions ("Deployment configured for unknown action"). Andrei added the post-action "TestFlight Internal Testing" with the group "AIA" to the Mac workflow in App Store Connect (Xcode Cloud → Manage Workflows) on 2026-12-03, so a Mac build reaches the group by itself: Mac build 0.1.0 (12) was `IN_BETA_TESTING` in "AIA" with nobody adding it (checked through `GET /v1/builds?filter[betaGroups]=4487e33b-9fc2-4272-87c9-10c7f8e1577f`, platform `MAC_OS`). Without the post-action a Mac build stays `READY_FOR_BETA_TESTING` although the group has access to all builds; then it is added by hand with `POST /v1/betaGroups/4487e33b-9fc2-4272-87c9-10c7f8e1577f/relationships/builds` and the build id, as 0.1.0 (10) was. Xcode Cloud numbers builds per product across workflows, so the iPhone and the Mac build of one push get two consecutive numbers. On 2026-12-03 at 17:52 UTC the push of `9e1a209` to `release` started neither workflow in 13 minutes (GitHub Actions on the repository had just stopped with a billing message, maybe related); `scripts/asc.ts start` then built it as Mac 0.1.0 (16) and iPhone 0.1.0 (17). So after a push check `scripts/asc.ts runs` within a few minutes. `scripts/asc.ts runs` shows both workflows' runs, `builds` both platforms.

Installing on the Mac: Tailscale signed in to the tailnet; TestFlight from the Mac App Store, signed in with the Apple ID of the internal group; Crew → Install. On first start Settings opens: the same server address as on the iPhone (`wss://<server>.<tailnet>.ts.net:8443/ws`). Allow notifications when asked; the microphone is asked on the first voice message or call.

## 8. Next

- RECAPP (after this): a shared demo view during a call, on the Mac and the phones; the Mac window has room for it as a second detail column or an overlay on the chat pane like the call screen.
- The Mac idiom with a metrics pass (section 2), if the iPad look on the Mac bothers him.
- APNs for the Mac (pushes while the app is quit) needs a push entitlement in `CrewMac.entitlements` and `device.register` with a platform the server tells apart from the iPhone.
