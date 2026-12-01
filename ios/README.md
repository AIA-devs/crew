# Crew for iPhone

Native SwiftUI app for Crew. Plan: `docs/IPHONE.md`. Install guide for Andrei (Russian): `docs/IPHONE-GUIDE-RU.md`.

## Layout

- `Crew.xcodeproj` — generated from `project.yml`; open it in Xcode 26, pick a Team, press Run.
- `project.yml` — XcodeGen spec (app target `Crew`, iOS 17, Swift 5 language mode, local package `CrewKit`).
- `Config/Crew.xcconfig` — bundle id (`CREW_BUNDLE_ID`), version and build number.
- `App/` — the SwiftUI app: `CrewModel` (an `@Observable` wrapper around `CrewConnection`), agent list, chat, settings, `Assets.xcassets` (1024 px app icon, accent colour). A synchronized folder: new files in it are picked up by Xcode without regenerating.
- `CrewKit/` — Swift package, Foundation only, builds and is tested on Linux:
  - `Models.swift`, `MessageBody.swift`, `JSONValue.swift` — the types of ARCHITECTURE.md section 13; message bodies stay raw JSON with typed accessors.
  - `Frames.swift` — `ServerFrame` (decoded by `t`, unknown types become `.unknown`) and `ClientFrame` (including `device.register` and `presence`).
  - `CrewState.swift` — pure reducer: `apply(_ frame:)`.
  - `Outbox.swift` — section 13.1 delivery: `clientId` per input, resend after reconnect until acked, "not delivered" after 45 s; `Liveness` (dead after 60 s of silence) and `Backoff`.
  - `Presentation.swift` — agent rows (status dot, preview, counter), chat items, initials.
  - `CrewConnection.swift` — actor over a `WebSocketTransport`: reconnects with backoff, answers `ping`, resends the outbox, replays `device.register` and `presence` on every connect, pairs `call.audio` headers with their binary frames.
  - `Transport.swift` — `URLSessionWebSocketTransport` (default URL `wss://claude-box.tail44dc01.ts.net:8443/ws`).
  - `Tests/CrewKitTests/Fixtures/` — frames captured from a real Crew server in fake mode; `Scripts/capture-fixtures.mjs` captures them again.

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
CREW_LIVE_URL=ws://127.0.0.1:<port>/ws LD_LIBRARY_PATH=~/.local/share/curl-ws/lib swift test --filter LiveTests
```

The Linux `URLSessionWebSocketTask` needs a libcurl with WebSocket support. Ubuntu 24.04's libcurl 8.5 has none ("WebSockets not supported by libcurl"), so the live tests load the curl 8.11.1 build in `~/.local/share/curl-ws` (plain `ws://` only, no TLS). On iOS the transport uses Apple's own implementation.

## Regenerate the Xcode project

```sh
cd ios
xcodegen generate
```

`xcodegen` (2.49.0, built from source with the Linux Swift toolchain) is in `~/.local/bin` on claude-box. Commit `project.yml` and `Crew.xcodeproj` together.

## Not done yet

- Push notifications (APNs, PushKit) and the entitlements for them: need the paid Apple Developer Program.
- Calls (CallKit, audio capture and playback), voice messages, answering question cards from the app.
- Sub-agents panel, voices, reply to a message, offline cache of the outbox across app restarts.
- Authentication of the native client (the server accepts it without an `Origin` header for now).
