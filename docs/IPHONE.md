# Crew for iPhone: research and plan

Written 2026-12-01. Status: proposal, waiting for Andrei's answers (end of this file).

## 1. What the app must do

Everything Andrei does in Crew today, on the phone, also when the app is closed:

- Agent list with status and counters; chats with text, Markdown, voice messages, call rows, notices.
- Question cards: Yes, options, free text, voice answer; answering from the notification without opening the app.
- Calls: outgoing; incoming when the app is closed or the phone is locked; hands-free with the screen off (on the street, phone in the pocket, AirPods).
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
- **Messages and cards:** an alert push with the agent name and a short preview (like Telegram: the text passes through Apple), the badge = attention. Card notifications carry "Yes" and "Answer" (text field); the app gets a few seconds in the background to send the answer over Tailscale.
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

- **Xcode Cloud** (25 compute hours a month included in the Developer Program): every push to the app branch builds the app and puts it into TestFlight; the phone installs it automatically. Needs the repository on GitHub (Crew has no remote yet, a private repo) and a one-time setup in Xcode on his Mac (about 15 minutes, with an agent guiding).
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

| | What | Agent time | Needs Andrei |
|---|---|---|---|
| M0 | Server: device registry, APNs sender, push policy, auth for the app; iOS project skeleton and Swift protocol client tested on Linux | 2 days | nothing (can start now) |
| M1 | App: agent list, chats, Markdown, cards, notifications with Yes/Answer, voice messages; first TestFlight build | 4–5 days | account, keys, Xcode Cloud setup |
| M2 | Calls: outgoing; incoming over PushKit + CallKit with the app closed and the phone locked; native audio (voice processing, VAD, streamed playback), AirPods, screen off | 4–5 days | tries calls on his phone |
| M3 | Reply to a message, sub-agents panel, voices, dark theme, offline cache, RVN without Telegram | 2–3 days | daily use, feedback |

About 2.5–3 weeks of calendar time. The slow part is the round trip through his phone: agents cannot see the iPhone screen, so every call and notification test is his try plus a short note, unless his Mac is available as a build host (simulator screenshots; CallKit and VoIP pushes still need the real phone).

## 8. Questions for Andrei

1. **Native or hybrid?** Recommendation: native SwiftUI.
2. **Apple Developer Program, 99 USD a year**, on his Apple ID. Recommendation: yes, it is the only way to get calls with the app closed.
3. **Builds:** a private GitHub repository for Crew plus Xcode Cloud (recommended), and optionally his Mac as a build host?
4. **Notification text through Apple:** a short preview of the message (like Telegram, recommended) or only "New message from RVN"?
5. **A quick PWA with web push in the meantime** (about 2 days, notifications for messages and cards on the phone, no calls)? Recommendation: no, M1 comes about a week after the account is active.
