import Foundation
import XCTest
@testable import CrewKit

final class SystemCallTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func at(_ seconds: TimeInterval) -> Date {
        t0.addingTimeInterval(seconds)
    }

    func ring(_ id: String = "c9", status: CallStatus = .ringing) -> CallView {
        CallView(id: id, agentId: "hb", direction: .outgoing, status: status, reason: "Deploy is stuck", startedAt: "2026-12-06T17:00:00.000Z")
    }

    func session(_ callId: String?) -> CallSession {
        CallSession(agentId: "hb", callId: callId, since: t0)
    }

    func ends(_ entries: [(call: SystemCall, end: SystemCallEnd)]) -> [String: SystemCallEnd] {
        Dictionary(uniqueKeysWithValues: entries.map { ($0.call.callId, $0.end) })
    }

    func testTheVoIPPayloadIsTheServersRingPayload() {
        let payload = VoIPPayload(dictionary: ["callId": "c9", "agentId": "hb", "agentName": "HeartBit", "reason": "Deploy is stuck"])
        XCTAssertEqual(payload, VoIPPayload(callId: "c9", agentId: "hb", agentName: "HeartBit", reason: "Deploy is stuck"))
        XCTAssertEqual(VoIPPayload(dictionary: ["callId": "c9", "agentId": "hb", "agentName": "  "])?.agentName, "hb")
        XCTAssertEqual(VoIPPayload(dictionary: ["callId": "c9"])?.agentName, "Crew")
        XCTAssertEqual(VoIPPayload(dictionary: ["callId": "c9"])?.reason, "")
        XCTAssertNil(VoIPPayload(dictionary: ["agentId": "hb"]))
        XCTAssertNil(VoIPPayload(dictionary: ["callId": " "]))
        XCTAssertNil(VoIPPayload(dictionary: ["callId": 9]))
    }

    func testAReportedCallRingsUntilAnsweredOrRemoved() {
        var book = SystemCallBook()
        let uuid = UUID()
        book.report(callId: "c9", agentId: "hb", uuid: uuid, now: t0)
        XCTAssertEqual(book.report(callId: "c9", agentId: "hb", uuid: UUID(), now: at(1)).uuid, uuid)
        XCTAssertTrue(book.rings("c9"))
        XCTAssertFalse(book.rings("c7"))
        XCTAssertEqual(book.call(uuid: uuid)?.callId, "c9")
        XCTAssertEqual(book.answer(uuid: uuid)?.answered, true)
        XCTAssertFalse(book.rings("c9"))
        XCTAssertNil(book.answer(uuid: UUID()))
        XCTAssertEqual(book.remove(uuid: uuid)?.callId, "c9")
        XCTAssertTrue(book.isEmpty)
    }

    func testARingStaysWhileTheServerRingsAndEndsAsTheServerSays() {
        var book = SystemCallBook()
        for id in ["c1", "c2", "c3", "c4", "c5"] {
            book.report(callId: id, agentId: "hb", uuid: UUID(), now: t0)
        }
        let known: [String: CallView] = [
            "c1": ring("c1"),
            "c2": ring("c2", status: .active),
            "c3": ring("c3", status: .declined),
            "c4": ring("c4", status: .missed),
            "c5": ring("c5", status: .ended),
        ]
        let ended = book.sync(known: known, session: nil, now: at(2))
        XCTAssertEqual(ends(ended), ["c2": .answeredElsewhere, "c3": .declinedElsewhere, "c4": .unanswered, "c5": .remoteEnded])
        XCTAssertEqual(book.calls.keys.sorted(), ["c1"])
        XCTAssertTrue(book.sync(known: known, session: nil, now: at(SystemCallBook.ringTimeout - 1)).isEmpty)
        XCTAssertEqual(ends(book.sync(known: known, session: nil, now: at(SystemCallBook.ringTimeout))), ["c1": .unanswered])
        XCTAssertTrue(book.isEmpty)
    }

    func testARingTheServerNeverConfirmsEndsAsFailed() {
        var book = SystemCallBook()
        book.report(callId: "c9", agentId: "hb", uuid: UUID(), now: t0)
        XCTAssertTrue(book.sync(known: [:], session: nil, now: at(SystemCallBook.unconfirmedTimeout - 1)).isEmpty)
        XCTAssertEqual(ends(book.sync(known: [:], session: nil, now: at(SystemCallBook.unconfirmedTimeout))), ["c9": .failed])
    }

    func testAnAnsweredCallLastsAsLongAsItsSession() {
        var book = SystemCallBook()
        let uuid = UUID()
        book.report(callId: "c9", agentId: "hb", uuid: uuid, now: t0)
        book.answer(uuid: uuid)
        XCTAssertTrue(book.sync(known: [:], session: session("c9"), now: at(200)).isEmpty)
        XCTAssertTrue(book.sync(known: ["c9": ring(status: .active)], session: session("c9"), now: at(300)).isEmpty)
        XCTAssertEqual(ends(book.sync(known: ["c9": ring(status: .ended)], session: nil, now: at(301))), ["c9": .remoteEnded])

        book.report(callId: "c8", agentId: "hb", uuid: uuid, now: t0)
        book.answer(uuid: uuid)
        XCTAssertEqual(ends(book.sync(known: ["c8": ring("c8", status: .active)], session: session("c7"), now: at(1))), ["c8": .answeredElsewhere])

        book.report(callId: "c6", agentId: "hb", uuid: uuid, now: t0)
        book.answer(uuid: uuid)
        XCTAssertEqual(ends(book.sync(known: [:], session: nil, now: at(1))), ["c6": .failed])
    }

    func testResetEmptiesTheBook() {
        var book = SystemCallBook()
        book.report(callId: "c9", agentId: "hb", uuid: UUID(), now: t0)
        book.report(callId: "c8", agentId: "hb", uuid: UUID(), now: t0)
        XCTAssertEqual(book.removeAll().map(\.callId).sorted(), ["c8", "c9"])
        XCTAssertTrue(book.isEmpty)
    }
}
