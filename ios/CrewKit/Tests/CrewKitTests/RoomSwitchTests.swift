import Foundation
import XCTest
@testable import CrewKit

final class RoomSwitchTests: CallTransferCase {
    func pressed(_ machine: inout CallMachine, at seconds: TimeInterval = 10) -> [CallEffect] {
        machine.press(key: "agent:eth", name: "Ethflow", to: .agent("eth"), clientId: "s1", now: at(seconds))
    }

    func testAPressAsksTheServerToSwitchAndASecondPressWaits() {
        var machine = talking()
        let effects = pressed(&machine)
        XCTAssertEqual(calls(effects), [.callSwitch(callId: "c7", to: .agent("eth"), clientId: "s1")])
        XCTAssertEqual(toasts(effects), [])
        XCTAssertEqual(machine.press?.key, "agent:eth")
        XCTAssertEqual(machine.press?.callId, "c7")
        XCTAssertEqual(machine.press(key: "agent:hb", name: "HeartBit", to: .agent("hb"), clientId: "s2", now: at(11)), [])
        XCTAssertEqual(machine.press?.clientId, "s1")
    }

    func testWithNoConnectionThePressSaysSoAndSendsNothing() {
        var machine = talking()
        _ = machine.connection(.offline)
        let effects = pressed(&machine)
        XCTAssertEqual(calls(effects), [])
        XCTAssertEqual(toasts(effects), [RoomPress.offline])
        XCTAssertNil(machine.press)
    }

    func testARefusalShowsTheServersSentenceAndFreesThePress() {
        var machine = talking()
        _ = pressed(&machine)
        let effects = machine.receive(.ack(clientId: "s1", callId: nil, error: "Ethflow is in another call"), now: at(10.4))
        XCTAssertEqual(toasts(effects), ["Ethflow is in another call"])
        XCTAssertNil(machine.press)
        XCTAssertEqual(machine.session?.callId, "c7")
        XCTAssertEqual(calls(machine.press(key: "agent:hb", name: "HeartBit", to: .agent("hb"), clientId: "s2", now: at(11))), [.callSwitch(callId: "c7", to: .agent("hb"), clientId: "s2")])
    }

    func testTheServersOrderStopAudioThenTheLegsThenTheAckEndsThePress() {
        var machine = talking()
        _ = pressed(&machine)
        XCTAssertEqual(machine.receive(.callStopAudio(callId: "c7"), now: at(10.2)), [.stopPlayback])
        XCTAssertNotNil(machine.press)
        let leg = machine.receive(.call(next), now: at(10.3))
        XCTAssertEqual(calls(leg), [.callAccept(callId: "c8")])
        XCTAssertNil(machine.press)
        _ = machine.receive(.call(left), now: at(10.31))
        XCTAssertEqual(machine.receive(.ack(clientId: "s1", callId: nil, error: nil), now: at(10.4)), [])
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.tick(now: at(60)).filter { if case .toast = $0 { return true }; return false }, [])
    }

    func testNoAckIn30sSaysTheCallDidNotReachThem() {
        var machine = talking()
        _ = pressed(&machine)
        XCTAssertEqual(toasts(machine.tick(now: at(39.9))), [])
        XCTAssertNotNil(machine.press)
        XCTAssertEqual(toasts(machine.tick(now: at(40))), ["The call did not reach Ethflow"])
        XCTAssertNil(machine.press)
        XCTAssertEqual(machine.session?.callId, "c7")
    }

    func testAGoodAckWithNoLegIn5sSaysTheCallDidNotReachThem() {
        var machine = talking()
        _ = pressed(&machine)
        _ = machine.receive(.ack(clientId: "s1", callId: nil, error: nil), now: at(11))
        XCTAssertEqual(machine.press?.ackedAt, at(11))
        XCTAssertEqual(toasts(machine.tick(now: at(15.9))), [])
        XCTAssertEqual(toasts(machine.tick(now: at(16))), ["The call did not reach Ethflow"])
        XCTAssertNil(machine.press)
    }

    func testALateLegIsStillFollowedAndTheSentenceGoes() {
        var machine = talking()
        _ = pressed(&machine)
        _ = machine.tick(now: at(40))
        let effects = machine.receive(.call(next), now: at(41))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c8")])
        XCTAssertTrue(effects.contains(.clearToast("The call did not reach Ethflow")))
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.session?.transfer?.line, "Raven left · Ethflow joined")
    }

    func testANewPressTakesTheLostSentenceAway() {
        var machine = talking()
        _ = pressed(&machine)
        _ = machine.tick(now: at(40))
        let effects = machine.press(key: "agent:hb", name: "HeartBit", to: .agent("hb"), clientId: "s2", now: at(42))
        XCTAssertTrue(effects.contains(.clearToast("The call did not reach Ethflow")))
        XCTAssertEqual(calls(effects), [.callSwitch(callId: "c7", to: .agent("hb"), clientId: "s2")])
    }

    func testThereIsNoPressWithoutACallOrWhileTheCallMoves() {
        var idle = CallMachine()
        _ = idle.connection(.open)
        XCTAssertEqual(idle.press(key: "agent:eth", name: "Ethflow", to: .agent("eth"), now: at(1)), [])
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        XCTAssertEqual(machine.session?.moving, true)
        XCTAssertEqual(pressed(&machine, at: 30.2), [])
        XCTAssertNil(machine.press)
    }

    func testTheNextAgentIsJoiningUntilItsFirstSound() {
        var machine = talking()
        _ = machine.receive(.call(next), now: at(30))
        XCTAssertEqual(machine.session?.joining, at(30))
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: machine.phase, offline: false), .joining)
        let filler = CallAudioHeader(callId: "c8", seq: 1, mime: "audio/wav", kind: "filler")
        _ = machine.audio(filler, Data([1]), now: at(30.5))
        XCTAssertEqual(machine.session?.joining, at(30))
        let reply = CallAudioHeader(callId: "c8", seq: 2, mime: "audio/wav", kind: "reply")
        _ = machine.audio(reply, Data([2]), now: at(31))
        XCTAssertNil(machine.session?.joining)
        XCTAssertNotEqual(CallStagePhase.of(machine.session!, phase: machine.phase, offline: false), .joining)
    }

    func testTheNextAgentSpeakingOrSayingALineEndsJoiningToo() {
        var spoke = talking()
        _ = spoke.receive(.call(next), now: at(30))
        _ = spoke.receive(.callPhase(callId: "c7", phase: .speaking), now: at(30.2))
        XCTAssertNotNil(spoke.session?.joining)
        _ = spoke.receive(.callPhase(callId: "c8", phase: .speaking), now: at(30.4))
        XCTAssertNil(spoke.session?.joining)

        var wrote = talking()
        _ = wrote.receive(.call(next), now: at(30))
        let lines = [TranscriptLine(who: "agent", text: "I am here", at: "")]
        _ = wrote.receive(.call(call("c8", agentId: "eth", transcript: lines, from: next.from)), now: at(31))
        XCTAssertNil(wrote.session?.joining)
    }

    func testJoiningLastsAtMost10sAndMutedShowsOverIt() {
        var machine = talking()
        _ = machine.receive(.call(next), now: at(30))
        machine.session?.muted = true
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: nil, offline: false), .muted)
        machine.session?.muted = false
        _ = machine.tick(now: at(39.9))
        XCTAssertNotNil(machine.session?.joining)
        _ = machine.tick(now: at(40))
        XCTAssertNil(machine.session?.joining)
    }

    func testTheSessionCarriesTheRoomAndTheTimeTheChainBegan() {
        var machine = talking()
        XCTAssertNil(machine.session?.room)
        let seats = [RoomSeat(agentId: "eth", name: "Ethflow", state: .here), RoomSeat(agentId: "rvn", name: "Raven", state: .left, leftAt: 1_800_000_030_000)]
        let first = "2026-12-01T09:58:00.000Z"
        var leg = next
        leg.room = seats
        leg.firstAt = first
        _ = machine.receive(.call(leg), now: at(30))
        XCTAssertEqual(machine.session?.room, seats)
        XCTAssertEqual(machine.session?.firstAt, CrewDate.parse(first))
        XCTAssertEqual(CallClock.since(machine.session!, calls: machine.calls), CrewDate.parse(first))
        var bare = next
        bare.transcript = [TranscriptLine(who: "agent", text: "Hi", at: "")]
        _ = machine.receive(.call(bare), now: at(31))
        XCTAssertEqual(machine.calls["c8"]?.room, seats)
        XCTAssertEqual(machine.session?.room, seats)
    }

    func testTheTimerIgnoresAFirstAtThatIsOnlyThisLegsStart() {
        var plain = call()
        plain.firstAt = started
        XCTAssertNil(CallClock.first(plain))
        var machine = talking()
        _ = machine.receive(.call(plain), now: at(2))
        XCTAssertNil(machine.session?.firstAt)
        XCTAssertEqual(CallClock.since(machine.session!, calls: machine.calls), CrewDate.parse(started))
    }

    func testTheJoinedLineIsTimedFromTheArrivalOfTheFarLeg() {
        var machine = talking()
        machine.socket = workSocket
        _ = machine.receive(.call(away), now: at(30))
        XCTAssertEqual(machine.session?.transfer?.at, at(30))
        XCTAssertNil(machine.session?.transfer?.shownAt)
        XCTAssertEqual(machine.session?.transfer?.remaining(now: at(31)), 0)
        let clientId = arrived(&machine)
        let effects = machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(31.4)) + machine.receive(.call(landed), now: at(31.5))
        XCTAssertEqual(effects.filter { if case .arrived = $0 { return true }; return false }, [.arrived(macSocket)])
        XCTAssertEqual(machine.session?.transfer?.shownAt, at(31.4))
        XCTAssertEqual(machine.session?.transfer?.line, "Raven · Work left · Global · Mac joined")
        XCTAssertEqual(machine.session?.transfer?.spoken, "Global on Mac joined, Raven on Work left")
        XCTAssertEqual(machine.session?.transfer?.remaining(now: at(35.4)) ?? 0, 2, accuracy: 0.001)
        XCTAssertEqual(machine.session?.joining, at(31.4))
        var again = landed
        again.transcript = [TranscriptLine(who: "agent", text: "Hello from the Mac", at: "")]
        let later = machine.receive(.call(again), now: at(32))
        XCTAssertFalse(later.contains { if case .arrived = $0 { return true }; return false })
        XCTAssertNil(machine.session?.joining)
    }
}
