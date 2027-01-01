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
        XCTAssertEqual(book.calls.values.map(\.callId).sorted(), ["c1"])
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

    func testAnAnsweredCallFollowsItsSessionThroughATransfer() {
        var book = SystemCallBook()
        let uuid = UUID()
        book.report(callId: "c7", agentId: "hb", uuid: uuid, now: t0)
        book.answer(uuid: uuid)
        XCTAssertNil(book.follow(session("c7")))
        XCTAssertNil(book.follow(nil))
        var moved = session("c8")
        moved.agentId = "eth"
        moved.legs = ["c7"]
        let known: [String: CallView] = [
            "c7": ring("c7", status: .ended),
            "c8": CallView(id: "c8", agentId: "eth", direction: .incoming, status: .active, startedAt: "2026-12-06T17:01:00.000Z"),
        ]
        XCTAssertTrue(book.sync(known: known, session: moved, now: at(40)).isEmpty)
        XCTAssertEqual(book.calls.values.map(\.callId).sorted(), ["c7"])
        let followed = book.follow(moved)
        XCTAssertEqual(followed?.callId, "c8")
        XCTAssertEqual(followed?.agentId, "eth")
        XCTAssertEqual(followed?.uuid, uuid)
        XCTAssertEqual(followed?.reportedAt, t0)
        XCTAssertEqual(followed?.answered, true)
        XCTAssertEqual(book.calls.values.map(\.callId).sorted(), ["c8"])
        XCTAssertEqual(book.call(uuid: uuid)?.callId, "c8")
        XCTAssertNil(book.follow(moved))
        XCTAssertTrue(book.sync(known: known, session: moved, now: at(41)).isEmpty)

        var away = session(nil)
        away.agentId = "front"
        away.legs = ["c7", "c8"]
        away.moving = true
        XCTAssertNil(book.follow(away))
        XCTAssertTrue(book.sync(known: [:], session: away, now: at(50)).isEmpty)
        XCTAssertEqual(book.call(uuid: uuid)?.callId, "c8")
        var landed = away
        landed.callId = "c9"
        landed.moving = false
        XCTAssertEqual(book.follow(landed)?.callId, "c9")
        XCTAssertEqual(book.call(uuid: uuid)?.agentId, "front")
        XCTAssertTrue(book.sync(known: [:], session: landed, now: at(51)).isEmpty)
        let over = CallView(id: "c9", agentId: "front", direction: .incoming, status: .ended, startedAt: "2026-12-06T17:02:00.000Z")
        XCTAssertEqual(ends(book.sync(known: ["c9": over], session: nil, now: at(60))), ["c9": .remoteEnded])
        XCTAssertTrue(book.isEmpty)
    }

    func testOnlyAnAnsweredCallOfTheSessionsOwnLegsFollowsIt() {
        var book = SystemCallBook()
        let rung = UUID()
        book.report(callId: "c5", agentId: "hb", uuid: rung, now: t0)
        var moved = session("c8")
        moved.agentId = "eth"
        moved.legs = ["c7"]
        XCTAssertNil(book.follow(moved))
        XCTAssertTrue(book.rings("c5"))
        XCTAssertEqual(ends(book.sync(known: ["c5": ring("c5", status: .missed)], session: moved, now: at(1))), ["c5": .unanswered])

        let other = UUID()
        book.report(callId: "c6", agentId: "hb", uuid: other, now: t0)
        book.answer(uuid: other)
        XCTAssertNil(book.follow(moved))
        XCTAssertEqual(ends(book.sync(known: ["c6": ring("c6", status: .active)], session: moved, now: at(2))), ["c6": .answeredElsewhere])

        let gone = UUID()
        book.report(callId: "c7", agentId: "hb", uuid: gone, now: t0)
        book.answer(uuid: gone)
        XCTAssertEqual(ends(book.sync(known: ["c7": ring("c7", status: .ended)], session: nil, now: at(3))), ["c7": .remoteEnded])
    }

    func testTheSessionsSystemCallIsFoundByItsCurrentOrAnEarlierLeg() {
        var book = SystemCallBook()
        let uuid = UUID()
        book.report(callId: "c7", agentId: "hb", uuid: uuid, now: t0)
        book.answer(uuid: uuid)
        XCTAssertEqual(book.call(of: session("c7"))?.uuid, uuid)
        var moved = session("c8")
        moved.legs = ["c7"]
        XCTAssertEqual(book.call(of: moved)?.uuid, uuid)
        var moving = session(nil)
        moving.legs = ["c6", "c7"]
        moving.moving = true
        XCTAssertEqual(book.call(of: moving)?.uuid, uuid)
        XCTAssertEqual(book.call(of: moving)?.answered, true)
        XCTAssertNil(book.call(of: session("c5")))
        XCTAssertNil(book.call(of: session(nil)))
        let other = UUID()
        book.report(callId: "c8", agentId: "eth", uuid: other, now: t0)
        XCTAssertEqual(book.call(of: moved)?.uuid, other)
        XCTAssertEqual(book.call(of: moving)?.uuid, uuid)
    }

    func testResetEmptiesTheBook() {
        var book = SystemCallBook()
        book.report(callId: "c9", agentId: "hb", uuid: UUID(), now: t0)
        book.report(callId: "c8", agentId: "hb", uuid: UUID(), now: t0)
        XCTAssertEqual(book.removeAll().map(\.callId).sorted(), ["c8", "c9"])
        XCTAssertTrue(book.isEmpty)
    }

    func testVoIPUsesOnlyConfiguredCanonicalOriginsAndLiveLegacyRings() throws {
        let home = URL(string: "wss://home.test/ws")!
        let lab = URL(string: "wss://lab.test:8443/ws")!
        let message = ["callId": "c9", "agentId": "hb", "serverOrigin": "https://lab.test:8443"]
        let push = try XCTUnwrap(VoIPPayload(dictionary: message))
        XCTAssertEqual(push.configuredSocket([home, lab]), lab)
        XCTAssertNil(push.configuredSocket([home]))
        for bad in ["https://user@lab.test:8443", "https://lab.test:8443/ws", "https://lab.test:8443#private", "wss://lab.test:8443"] {
            var invalid = message
            invalid["serverOrigin"] = bad
            XCTAssertNil(VoIPPayload(dictionary: invalid))
        }
        let legacy = try XCTUnwrap(VoIPPayload(dictionary: ["callId": "c9", "agentId": "hb"]))
        XCTAssertNil(legacy.configuredSocket([home, lab]))
        var book = SystemCallBook()
        let call = book.report(callId: "c9", agentId: "hb", uuid: UUID(), now: t0)
        XCTAssertFalse(call.canAnswer(known: [:]))
        book.confirmLegacyRings([home: ["c9": ring()], lab: ["c9": ring()]])
        XCTAssertNil(book.call(uuid: call.uuid)?.socket)
        book.confirmLegacyRings([home: ["c9": ring(status: .active)], lab: ["c9": ring()]])
        XCTAssertEqual(book.call(uuid: call.uuid)?.socket, lab)
        book.confirmLegacyRings([home: ["c9": ring()]])
        XCTAssertEqual(book.call(uuid: call.uuid)?.socket, lab)
        XCTAssertNil(VoIPPayload.confirmedSocket(callId: "c9", agentId: "other", rings: [home: ["c9": ring()]]))
    }

    func testRingsAndDelayedActionsUseTheirOwnServerEvenForCollidingIDs() throws {
        let home = URL(string: "wss://home.test/ws")!
        let lab = URL(string: "wss://lab.test/ws")!
        var book = SystemCallBook()
        let first = book.report(callId: "c9", agentId: "hb", uuid: UUID(), now: t0, socket: home)
        book.answer(uuid: first.uuid)
        let second = book.report(callId: "c9", agentId: "hb", uuid: UUID(), now: at(1), socket: lab)
        XCTAssertNotEqual(first.uuid, second.uuid)
        XCTAssertFalse(book.rings("c9", on: home))
        XCTAssertTrue(book.rings("c9", on: lab))
        XCTAssertEqual(book.call("c9", on: lab)?.uuid, second.uuid)
        XCTAssertEqual(book.call(of: session("c9"), on: home)?.uuid, first.uuid)
        XCTAssertFalse(second.owns(session("c9"), on: home))
        XCTAssertFalse(first.owns(session("c9"), on: lab))
        XCTAssertFalse(second.canAnswer(known: [lab: ["c9": ring(status: .ended)]]))
        let ended = book.sync(known: ["c9": ring(status: .active)], session: session("c9"), now: at(5),
                              on: home, other: [lab: ["c9": ring()]])
        XCTAssertTrue(ended.isEmpty)
        let action = try XCTUnwrap(book.remove(uuid: second.uuid))
        XCTAssertEqual(action.socket, lab)
        XCTAssertEqual(book.call(uuid: first.uuid)?.socket, home)
    }

    func testCallKitKeepsTheUUIDAndUpdatesOriginOnAnExplicitServerTransfer() throws {
        let home = URL(string: "wss://home.test/ws")!
        let lab = URL(string: "wss://lab.test/ws")!
        var book = SystemCallBook()
        let original = book.report(callId: "c1", agentId: "hb", uuid: UUID(), now: t0, socket: home)
        book.answer(uuid: original.uuid)
        var transferred = session("c2")
        transferred.legs = ["c1"]
        let moved = try XCTUnwrap(book.follow(transferred, on: lab))
        XCTAssertEqual(moved.socket, lab)
        XCTAssertEqual(moved.uuid, original.uuid)
        XCTAssertNil(book.call("c1", on: home))
        XCTAssertTrue(moved.owns(transferred, on: lab))
        XCTAssertFalse(moved.owns(transferred, on: home))
    }
}
