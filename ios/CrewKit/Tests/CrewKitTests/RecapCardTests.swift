import Foundation
import XCTest
@testable import CrewKit

final class RecapCardTests: XCTestCase {
    let socket = URL(string: "wss://claude-box.tail44dc01.ts.net:8443/ws")!

    func recap(_ id: Int, _ body: JSONValue, kind: MessageKind = .recap) -> Message {
        Message(id: id, agentId: "rvn", role: .agent, kind: kind, body: body, createdAt: "2026-12-02T10:00:00.000Z")
    }

    func date(_ text: String) throws -> Date {
        try XCTUnwrap(CrewDate.parse(text))
    }

    func testReadyCardFromTheContract() throws {
        let message = try Fixture.message("message-recap-ready.json")
        XCTAssertEqual(message.kind, .recap)
        XCTAssertEqual(message.kind.rawValue, "recap")
        XCTAssertEqual(message.role, .agent)
        let card = try XCTUnwrap(message.recap)
        XCTAssertEqual(card.recapId, "r12")
        XCTAssertEqual(card.title, "Login screen")
        XCTAssertEqual(card.heading, "Login screen")
        XCTAssertEqual(card.subagent, RecapCard.Subagent(id: "thread-sub-7", title: "vw-311 · Fix the login form"))
        XCTAssertEqual(card.fromLine, "from vw-311 · Fix the login form")
        XCTAssertEqual(card.task, "login-screen")
        XCTAssertEqual(card.status, .ready)
        XCTAssertTrue(card.isReady)
        XCTAssertFalse(card.isPreparing)
        XCTAssertNil(card.step)
        XCTAssertFalse(card.playable)
        XCTAssertEqual(card.startedDate, try date("2026-12-02T10:00:00.000Z"))
        XCTAssertEqual(card.readyDate, try date("2026-12-02T10:03:18.000Z"))
        XCTAssertEqual(card.durationMs, 198000)
        XCTAssertEqual(card.duration, "3:18")
        XCTAssertEqual(card.points, 5)
        XCTAssertNil(card.error)
        XCTAssertEqual(card.text, "Recap «Login screen» · ready · 3:18")
        XCTAssertEqual(card.summary, "Recap «Login screen» · ready · 3:18")
        XCTAssertFalse(card.ticks)
        XCTAssertEqual(card.statusLine(now: try date("2026-12-02T11:00:00.000Z")), "3:18 · 5 points")

        XCTAssertEqual(card.watchURL?.absoluteString, "https://claude-box.tail44dc01.ts.net:4821/r/1a2b3c4d?k=viewer-key")
        XCTAssertTrue(card.showsWatch)
        XCTAssertTrue(card.canWatch)
        XCTAssertEqual(card.watchTitle, "Watch")
        XCTAssertTrue(card.canOpenInBrowser)

        XCTAssertEqual(card.posterURL(base: socket)?.absoluteString, "https://claude-box.tail44dc01.ts.net:8443/api/recaps/r12/poster")
        XCTAssertEqual(card.posterURL(base: URL(string: "ws://127.0.0.1:8080/ws"))?.absoluteString, "http://127.0.0.1:8080/api/recaps/r12/poster")
        XCTAssertNil(card.posterURL(base: nil))

        XCTAssertNil(TimelineItem.message(message).bubbleSide)
        XCTAssertEqual(CrewState.preview(of: message, agentName: "RVN"), "Recap «Login screen» · ready · 3:18")
        XCTAssertEqual(CrewState.preview(of: recap(80, ["recapId": "r30", "title": "Login screen", "status": "ready", "text": " "]), agentName: "RVN"), "Recap «Login screen»")
    }

    func testPreparingCardTicksAndUpdatesInPlace() throws {
        let message = try Fixture.message("message-recap-preparing.json")
        let card = try XCTUnwrap(message.recap)
        XCTAssertEqual(card.recapId, "r13")
        XCTAssertEqual(card.status, .preparing)
        XCTAssertTrue(card.isPreparing)
        XCTAssertEqual(card.step, "Reading the thread")
        XCTAssertNil(card.task)
        XCTAssertNil(card.readyAt)
        XCTAssertNil(card.durationMs)
        XCTAssertNil(card.duration)
        XCTAssertNil(card.points)
        XCTAssertNil(card.poster)
        XCTAssertNil(card.posterURL(base: socket))
        XCTAssertTrue(card.ticks)
        XCTAssertEqual(card.statusLine(now: try date("2026-12-02T11:01:20.400Z")), "Preparing · Reading the thread · 1:20")
        XCTAssertEqual(card.statusLine(now: try date("2026-12-02T11:00:05.000Z")), "Preparing · Reading the thread · 0:05")
        XCTAssertEqual(card.statusLine(now: try date("2026-12-02T10:59:00.000Z")), "Preparing · Reading the thread · 0:00")
        XCTAssertEqual(card.statusLine(now: try date("2026-12-02T12:02:03.000Z")), "Preparing · Reading the thread · 62:03")
        XCTAssertTrue(card.showsWatch)
        XCTAssertFalse(card.canWatch)
        XCTAssertEqual(card.watchTitle, "Watch while it prepares")
        XCTAssertTrue(card.canOpenInBrowser)

        var state = CrewState()
        state.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN")], messages: ["rvn": [message]]))
        XCTAssertEqual(state.agentRows().first?.preview, "Recap «Export to PDF» · preparing")

        let playable = recap(41, [
            "recapId": "r13", "title": "Export to PDF", "status": "preparing", "step": "Recording the voice", "playable": true,
            "startedAt": "2026-12-02T11:00:00.000Z", "url": "https://claude-box.tail44dc01.ts.net:4821/r/5e6f7a8b?k=viewer-key",
            "poster": "/api/recaps/r13/poster", "text": "Recap «Export to PDF» · preparing",
        ])
        XCTAssertFalse(state.upsert(playable))
        let first = try XCTUnwrap(state.messages(for: "rvn").first?.recap)
        XCTAssertEqual(state.messages(for: "rvn").count, 1)
        XCTAssertTrue(first.canWatch)
        XCTAssertEqual(first.watchTitle, "Watch while it prepares")
        XCTAssertEqual(first.posterURL(base: socket)?.absoluteString, "https://claude-box.tail44dc01.ts.net:8443/api/recaps/r13/poster")

        let ready = recap(41, [
            "recapId": "r13", "title": "Export to PDF", "status": "ready", "playable": true, "startedAt": "2026-12-02T11:00:00.000Z",
            "readyAt": "2026-12-02T11:04:00.000Z", "durationMs": 95000, "points": 1,
            "url": "https://claude-box.tail44dc01.ts.net:4821/r/5e6f7a8b?k=viewer-key", "poster": "/api/recaps/r13/poster",
            "text": "Recap «Export to PDF» · ready · 1:35",
        ])
        XCTAssertFalse(state.upsert(ready))
        let done = try XCTUnwrap(state.messages(for: "rvn").first?.recap)
        XCTAssertEqual(state.messages(for: "rvn").count, 1)
        XCTAssertEqual(done.status, .ready)
        XCTAssertFalse(done.ticks)
        XCTAssertEqual(done.statusLine(now: Date()), "1:35 · 1 point")
        XCTAssertEqual(done.watchTitle, "Watch")
        XCTAssertEqual(state.agentRows().first?.preview, "Recap «Export to PDF» · ready · 1:35")
    }

    func testFailedCard() throws {
        let message = try Fixture.message("message-recap-failed.json")
        let card = try XCTUnwrap(message.recap)
        XCTAssertEqual(card.recapId, "r14")
        XCTAssertEqual(card.status, .failed)
        XCTAssertTrue(card.isFailed)
        XCTAssertNil(card.subagent)
        XCTAssertNil(card.fromLine)
        XCTAssertEqual(card.task, "settings")
        XCTAssertEqual(card.error, "The site did not come up in 90 s")
        XCTAssertEqual(card.statusLine(now: Date()), "Could not prepare: The site did not come up in 90 s")
        XCTAssertFalse(card.ticks)
        XCTAssertFalse(card.showsWatch)
        XCTAssertFalse(card.canWatch)
        XCTAssertNil(card.watchURL)
        XCTAssertFalse(card.canOpenInBrowser)
        XCTAssertNil(TimelineItem.message(message).bubbleSide)

        let bare = try XCTUnwrap(recap(43, ["recapId": "r15", "status": "failed", "error": "  ", "playable": true, "url": "https://claude-box.tail44dc01.ts.net:4821/r/x?k=1"]).recap)
        XCTAssertEqual(bare.statusLine(now: Date()), "Could not prepare")
        XCTAssertFalse(bare.canWatch)
        XCTAssertTrue(bare.canOpenInBrowser)
    }

    func testMissingAndOddFields() throws {
        let bare = try XCTUnwrap(recap(50, ["recapId": " r20 ", "status": "preparing"]).recap)
        XCTAssertEqual(bare.recapId, "r20")
        XCTAssertEqual(bare.title, "")
        XCTAssertEqual(bare.heading, "Recap")
        XCTAssertNil(bare.subagent)
        XCTAssertNil(bare.fromLine)
        XCTAssertNil(bare.task)
        XCTAssertNil(bare.step)
        XCTAssertFalse(bare.playable)
        XCTAssertNil(bare.startedAt)
        XCTAssertFalse(bare.ticks)
        XCTAssertEqual(bare.statusLine(now: Date()), "Preparing")
        XCTAssertNil(bare.url)
        XCTAssertNil(bare.watchURL)
        XCTAssertFalse(bare.canWatch)
        XCTAssertFalse(bare.canOpenInBrowser)
        XCTAssertNil(bare.posterURL(base: socket))
        XCTAssertEqual(bare.text, "")
        XCTAssertEqual(bare.summary, "Recap «Recap»")

        XCTAssertEqual(try XCTUnwrap(recap(51, ["recapId": "r21", "status": "queued", "step": "Waiting in line"]).recap).status, .preparing)
        XCTAssertEqual(try XCTUnwrap(recap(52, ["recapId": "r21", "status": " READY "]).recap).status, .ready)
        XCTAssertEqual(try XCTUnwrap(recap(53, ["recapId": "r21", "status": ""]).recap).status, .preparing)

        XCTAssertNil(recap(54, ["status": "ready", "title": "No id", "text": "Recap «No id»"]).recap)
        XCTAssertNil(recap(55, ["recapId": "  ", "status": "ready"]).recap)
        XCTAssertNil(recap(56, ["recapId": 12, "status": "ready"]).recap)
        XCTAssertNil(recap(57, ["recapId": "r22", "title": "No status"]).recap)
        XCTAssertNil(recap(58, ["recapId": "r22", "status": 1]).recap)
        XCTAssertNil(recap(59, "Recap «Plain»").recap)
        XCTAssertNil(recap(60, .null).recap)
        XCTAssertNil(recap(61, ["recapId": "r22", "status": "ready"], kind: .text).recap)

        let odd = try XCTUnwrap(recap(62, [
            "recapId": "r23", "title": "  Odd  ", "status": "ready", "playable": "yes", "durationMs": "198000", "points": -1,
            "subagent": "thread-1", "url": "javascript:alert(1)", "poster": "//evil.example/x.png", "startedAt": "yesterday", "error": 5,
        ]).recap)
        XCTAssertEqual(odd.title, "Odd")
        XCTAssertFalse(odd.playable)
        XCTAssertNil(odd.durationMs)
        XCTAssertNil(odd.points)
        XCTAssertNil(odd.subagent)
        XCTAssertNil(odd.watchURL)
        XCTAssertFalse(odd.canWatch)
        XCTAssertFalse(odd.canOpenInBrowser)
        XCTAssertNil(odd.posterURL(base: socket))
        XCTAssertNil(odd.startedDate)
        XCTAssertNil(odd.error)
        XCTAssertEqual(odd.statusLine(now: Date()), "Ready")

        let untitled = try XCTUnwrap(recap(63, ["recapId": "r24", "status": "ready", "subagent": ["id": "t", "title": "  "], "durationMs": 198_499, "url": "ftp://files.example/r"]).recap)
        XCTAssertEqual(untitled.subagent, RecapCard.Subagent(id: "t", title: ""))
        XCTAssertNil(untitled.fromLine)
        XCTAssertEqual(untitled.statusLine(now: Date()), "3:18")
        XCTAssertNil(untitled.watchURL)
        XCTAssertFalse(untitled.canWatch)
        XCTAssertEqual(try XCTUnwrap(recap(64, ["recapId": "r25", "status": "ready", "durationMs": 198_500]).recap).duration, "3:19")
        XCTAssertEqual(try XCTUnwrap(recap(65, ["recapId": "r25", "status": "ready", "points": 3]).recap).statusLine(now: Date()), "3 points")
        XCTAssertEqual(try XCTUnwrap(recap(66, ["recapId": "r25", "status": "ready", "durationMs": 0, "points": 0]).recap).statusLine(now: Date()), "0:00")
        XCTAssertNil(try XCTUnwrap(recap(67, ["recapId": "r25", "status": "ready", "poster": "api/recaps/r25/poster"]).recap).posterURL(base: socket))
        XCTAssertNil(try XCTUnwrap(recap(68, ["recapId": "r25", "status": "ready", "poster": "/api/recaps/r25/poster"]).recap).posterURL(base: URL(string: "file:///tmp/ws")))

        XCTAssertEqual(RecapCard.clock(seconds: 0), "0:00")
        XCTAssertEqual(RecapCard.clock(seconds: 9), "0:09")
        XCTAssertEqual(RecapCard.clock(seconds: 198), "3:18")
        XCTAssertEqual(RecapCard.clock(seconds: 3600), "60:00")
        XCTAssertEqual(RecapCard.clock(seconds: -4), "0:00")
    }

    func testAMalformedRecapFallsBackToTheTextBubble() {
        let broken = recap(70, ["status": "ready", "text": "Recap «Login screen» · ready · 3:18"])
        XCTAssertNil(broken.recap)
        XCTAssertEqual(TimelineItem.message(broken).bubbleSide, .theirs)
        XCTAssertEqual(CrewState.preview(of: broken, agentName: "RVN"), "Recap «Login screen» · ready · 3:18")
        let unknown = recap(71, ["recapId": "r1", "status": "ready", "text": "Something new"], kind: MessageKind(rawValue: "showcase"))
        XCTAssertNil(unknown.recap)
        XCTAssertEqual(TimelineItem.message(unknown).bubbleSide, .theirs)
        XCTAssertEqual(CrewState.preview(of: unknown, agentName: "RVN"), "Something new")
    }

    func testRecapOriginForMicrophoneAccess() throws {
        let page = try XCTUnwrap(URL(string: "https://claude-box.tail44dc01.ts.net:4821/r/1a2b3c4d?k=viewer-key"))
        let origin = try XCTUnwrap(WebOrigin(url: page))
        XCTAssertEqual(origin, WebOrigin(scheme: "https", host: "claude-box.tail44dc01.ts.net", port: 4821))
        XCTAssertEqual(origin, WebOrigin(scheme: "HTTPS", host: "Claude-Box.tail44dc01.ts.net", port: 4821))
        XCTAssertNotEqual(origin, WebOrigin(scheme: "https", host: "claude-box.tail44dc01.ts.net", port: 8443))
        XCTAssertNotEqual(origin, WebOrigin(scheme: "http", host: "claude-box.tail44dc01.ts.net", port: 4821))
        XCTAssertNotEqual(origin, WebOrigin(scheme: "https", host: "evil.example", port: 4821))
        XCTAssertNotEqual(origin, WebOrigin(url: try XCTUnwrap(URL(string: "https://claude-box.tail44dc01.ts.net/r/1a2b3c4d"))))

        let plain = try XCTUnwrap(WebOrigin(url: try XCTUnwrap(URL(string: "https://example.com/r/1"))))
        XCTAssertEqual(plain.port, 443)
        XCTAssertEqual(plain, WebOrigin(scheme: "https", host: "example.com", port: 0))
        XCTAssertEqual(plain, WebOrigin(scheme: "https", host: "example.com", port: nil))
        XCTAssertEqual(plain, WebOrigin(scheme: "https", host: "example.com", port: 443))
        XCTAssertEqual(WebOrigin(scheme: "http", host: "example.com", port: 0)?.port, 80)

        XCTAssertNil(WebOrigin(scheme: "about", host: "blank", port: 0))
        XCTAssertNil(WebOrigin(scheme: "https", host: "", port: 443))
        XCTAssertNil(WebOrigin(scheme: "", host: "example.com", port: 443))
        XCTAssertNil(WebOrigin(url: try XCTUnwrap(URL(string: "about:blank"))))
    }
}
