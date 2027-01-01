import Foundation
import XCTest
@testable import CrewKit

final class MeetingStartTests: CallTransferCase {
    private let group: [SwitchTarget] = [.agent("rvn"), .server("Mac", agentId: "eth")]

    private var startFrame: ClientFrame {
        .callStart(agentId: "rvn", clientId: "mine", participants: group)
    }

    private func dialing() -> CallMachine {
        var machine = CallMachine()
        _ = machine.connection(.open)
        _ = machine.receive(.snapshot(agents: crew, messages: [:]), now: t0)
        let start = machine.start(agentId: "rvn", participants: group, clientId: "mine", now: t0)
        XCTAssertEqual(calls(start), [startFrame])
        _ = machine.micOpened(token: machine.micToken)
        XCTAssertEqual(machine.utterance(Data([4]), now: at(1)), [])
        return machine
    }

    private func reconnect(_ machine: inout CallMachine, room: String, at time: Double = 3) -> [CallEffect] {
        _ = machine.connection(.offline)
        _ = machine.connection(.open)
        return machine.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(call(room))]]), now: at(time))
    }

    func testReplayUsesSameClientAndSelectionAndOnlyItsAckReleasesBufferedSpeech() {
        var machine = dialing()
        let token = machine.micToken
        let replay = reconnect(&machine, room: "room")
        XCTAssertEqual(calls(replay), [startFrame])
        XCTAssertNil(machine.session?.callId)
        XCTAssertEqual(machine.session?.queued, 1)
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.receive(.ack(clientId: "unrelated", callId: "room", error: nil), now: at(4)), [])
        XCTAssertNil(machine.session?.callId)
        let ack = machine.receive(.ack(clientId: "mine", callId: "room", error: nil), now: at(5))
        XCTAssertEqual(ack, [.send(.callUtterance(callId: "room", mime: Wav.mime), Data([4]))])
        XCTAssertEqual(machine.session?.callId, "room")
        XCTAssertEqual(machine.session?.queued, 0)
        XCTAssertEqual(calls(reconnect(&machine, room: "room", at: 6)), [.callAccept(callId: "room")])
        XCTAssertEqual(calls(machine.hangUp(now: at(7))), [.callEnd(callId: "room")])
    }

    func testOtherDevicesRoomCannotBeAdoptedOrEndedOnRejectionOrMissingCallID() {
        for (id, error) in [("theirs", "Busy"), (nil, nil), ("", nil)] as [(String?, String?)] {
            var machine = dialing()
            XCTAssertEqual(calls(reconnect(&machine, room: "theirs")), [startFrame])
            XCTAssertEqual(machine.receive(.call(call("other")), now: at(4)), [])
            XCTAssertNil(machine.session?.callId)
            XCTAssertTrue(machine.speechStarted(playing: true).isEmpty)
            let failed = machine.receive(.ack(clientId: "mine", callId: id, error: error), now: at(5))
            XCTAssertTrue(failed.contains(.closeMic))
            XCTAssertTrue(calls(failed).isEmpty)
            XCTAssertNil(machine.session)
            XCTAssertEqual(machine.hangUp(now: at(6)), [])
            XCTAssertEqual(machine.receive(.call(call("third")), now: at(7)), [])
        }
    }

    func testCancelledOrTimedOutGroupNeverEndsByHostOrPassesOnUnconfirmedSpeech() {
        for cancel in [true, false] {
            var machine = dialing()
            let ended = cancel ? machine.hangUp(now: at(2)) : machine.tick(now: at(16))
            XCTAssertTrue(ended.contains(.closeMic))
            XCTAssertTrue(calls(ended).isEmpty)
            XCTAssertFalse(ended.contains { if case .sendVoice = $0 { return true }; return false })
            XCTAssertTrue(calls(reconnect(&machine, room: "theirs", at: 17)).isEmpty)
            XCTAssertTrue(machine.receive(.call(call("other")), now: at(18)).isEmpty)
            let late = machine.receive(.ack(clientId: "mine", callId: "mine-room", error: nil), now: at(19))
            XCTAssertEqual(calls(late), [.callEnd(callId: "mine-room")])
            XCTAssertNil(machine.session)
        }
    }

    func testCachedSuccessForAnEndedRoomCannotReopenItOrFlushSpeech() {
        var machine = dialing()
        _ = reconnect(&machine, room: "room")
        _ = machine.receive(.call(call("room", status: .ended)), now: at(4))
        let ack = machine.receive(.ack(clientId: "mine", callId: "room", error: nil), now: at(5))
        XCTAssertTrue(ack.contains(.closeMic))
        XCTAssertTrue(calls(ack).isEmpty)
        XCTAssertNil(machine.session)
    }

    func testNormalEndAfterReplayIsNotReportedAsADroppedCall() {
        var machine = dialing()
        _ = reconnect(&machine, room: "room")
        _ = machine.receive(.ack(clientId: "mine", callId: "room", error: nil), now: at(5))
        let end = machine.receive(.call(call("room", status: .ended)), now: at(40))
        XCTAssertEqual(toasts(end), ["Call ended"])
    }

    func testExpiredStartAckCannotEndACallOnTheCurrentHost() {
        var machine = dialing()
        _ = machine.hangUp(now: at(2))
        let late = machine.receive(.ack(clientId: "mine", callId: "already-gone", error: nil), now: at(33))
        XCTAssertTrue(late.isEmpty)
        XCTAssertNil(machine.session)
    }
}
