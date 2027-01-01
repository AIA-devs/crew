import Foundation
import XCTest
@testable import CrewKit

final class AudioCallReturnTests: CallTransferCase {
    func testAMoveThatNeverArrivesSendsTheAppHomeAndKeepsWhatHeSaidAsAVoiceMessage() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        _ = machine.connection(.offline)
        _ = machine.serverChanged(macSocket, now: at(30.1))
        let one = Wav.encode([0.1])
        let two = Wav.encode([0.2])
        _ = machine.utterance(one, now: at(31))
        _ = machine.utterance(two, now: at(32))
        XCTAssertEqual(CallMachine.moveTimeout, 10)
        XCTAssertEqual(machine.tick(now: at(39.9)), [])
        XCTAssertNotNil(machine.session)
        let failed = machine.tick(now: at(40))
        let joined = try! XCTUnwrap(Wav.join([one, two]))
        XCTAssertEqual(failed, [.closeMic, .stopPlayback, .returnHome, .sendVoice(agentId: "rvn", mime: Wav.mime, data: joined), .toast("The call did not reach Mac. What you said was sent as a message.")])
        XCTAssertNil(machine.session)
        _ = machine.connection(.open)
        XCTAssertEqual(calls(machine.receive(.snapshot(agents: crew, messages: [:]), now: at(45))), [])
        XCTAssertEqual(machine.tick(now: at(50)), [])
    }

    func testAMoveThatFailsWithNothingSaidOnlySendsTheAppHome() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        XCTAssertEqual(machine.tick(now: at(39.9)), [])
        XCTAssertEqual(machine.tick(now: at(40)), [.closeMic, .stopPlayback, .returnHome, .toast("The call did not reach Mac")])
        XCTAssertNil(machine.session)
        XCTAssertEqual(machine.tick(now: at(41)), [])
    }

    func testTheAppCanRefuseTheMoveAtOnce() {
        var machine = talking()
        XCTAssertEqual(machine.refuseMove(now: at(29)), [])
        XCTAssertNotNil(machine.session)
        _ = machine.receive(.call(away), now: at(30))
        XCTAssertEqual(machine.refuseMove(now: at(30.1)), [.closeMic, .stopPlayback, .returnHome, .toast("The call did not reach Mac")])
        XCTAssertNil(machine.session)
        XCTAssertEqual(machine.refuseMove(now: at(30.2)), [])
        XCTAssertEqual(machine.tick(now: at(45)), [])
    }

    func testEndingTheCallWhileItMovesSendsTheAppHomeQuietly() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        XCTAssertEqual(machine.hangUp(now: at(30.5)), [.closeMic, .stopPlayback, .returnHome])
        XCTAssertNil(machine.session)
        _ = machine.connection(.offline)
        XCTAssertEqual(machine.serverChanged(macSocket, now: at(30.6)), [])
        _ = machine.connection(.open)
        XCTAssertEqual(calls(machine.receive(.snapshot(agents: [], messages: [:]), now: at(31))), [])
        XCTAssertEqual(machine.tick(now: at(45)), [])
    }

    func testWhatHeSaidBeforeEndingAMovingCallGoesToTheAgentHeLeft() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        let wav = Wav.encode([0.1])
        _ = machine.utterance(wav, now: at(30.2))
        XCTAssertEqual(machine.session?.agentId, "front")
        XCTAssertEqual(machine.hangUp(now: at(30.5)), [.closeMic, .stopPlayback, .returnHome, .sendVoice(agentId: "rvn", mime: Wav.mime, data: wav), .toast("What you said offline will be sent as a message")])
    }

    func testEndingAfterTheStartWasSentWaitsForTheAckEndsThatCallThenGoesHome() {
        var machine = talking()
        let clientId = arrived(&machine)
        XCTAssertEqual(machine.hangUp(now: at(32)), [.awaitDeparture(at(35)), .closeMic, .stopPlayback])
        XCTAssertNil(machine.session)
        XCTAssertTrue(machine.departing)
        XCTAssertEqual(calls(machine.receive(.call(landed), now: at(32.2))), [])
        XCTAssertEqual(machine.departureDue(now: at(32.4)), [])
        let acked = machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(32.5))
        XCTAssertEqual(acked, [.send(.callEnd(callId: "c9"), nil), .returnHome])
        XCTAssertFalse(machine.departing)
        XCTAssertEqual(machine.departureDue(now: at(40)), [])
    }

    func testACallThatArrivedStaysOnItsNewServer() {
        var machine = talking()
        let clientId = arrived(&machine)
        let linked = machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(31.2))
        quiet(linked)
        XCTAssertEqual(machine.refuseMove(now: at(31.3)), [])
        XCTAssertEqual(machine.tick(now: at(60)).filter { $0 == .returnHome }, [])
        XCTAssertEqual(machine.hangUp(now: at(61)), [.send(.callEnd(callId: "c9"), nil), .closeMic, .stopPlayback])

        var over = talking()
        let other = arrived(&over)
        _ = over.receive(.ack(clientId: other, callId: "c9", error: nil), now: at(31.2))
        let ended = over.receive(.call(call("c9", agentId: "front", status: .ended, from: landed.from)), now: at(90))
        XCTAssertFalse(ended.contains(.returnHome))
        XCTAssertEqual(toasts(ended), ["Call ended"])
    }

    func testALegThatNamesAServerButNoTicketHasSimplyEnded() {
        for given in [nil, ""] as [String?] {
            var machine = talking()
            let gone = call(status: .ended, to: CallPeer(agentId: "front", name: "Global", environment: mac, ticket: given))
            let effects = machine.receive(.call(gone), now: at(30))
            XCTAssertEqual(switches(effects), [])
            XCTAssertEqual(calls(effects), [])
            XCTAssertFalse(effects.contains(.returnHome))
            XCTAssertFalse(effects.contains(.nextLeg))
            XCTAssertTrue(effects.contains(.closeMic))
            XCTAssertTrue(effects.contains(.endTone))
            XCTAssertEqual(toasts(effects), ["Call ended"])
            XCTAssertNil(machine.session)
            XCTAssertEqual(machine.tick(now: at(45)), [])
        }
    }

    func testTheCallOnlyMovesToAServerTheAppKnows() {
        let addresses = ["wss://other.example.test/ws", "http://10.0.0.5:4800/x?y", "https://user:pw@mac.example.test:8443", "https://mac.example.test:8443/#/front/call/x", "https://mac.example.test", "ftp://mac.example.test:8443", "mac", ""]
        for address in addresses {
            var machine = talking()
            let gone = call(status: .ended, to: CallPeer(agentId: "front", name: "Global", environment: CallEnvironment(name: "Mac", url: address), ticket: ticket))
            let effects = machine.receive(.call(gone), now: at(30))
            XCTAssertEqual(switches(effects), [], address)
            XCTAssertFalse(effects.contains(.returnHome), address)
            XCTAssertTrue(effects.contains(.endTone), address)
            XCTAssertEqual(toasts(effects), ["Call ended"], address)
            XCTAssertNil(machine.session, address)
        }
        var alone = talking()
        alone.servers = []
        let effects = alone.receive(.call(away), now: at(30))
        XCTAssertEqual(switches(effects), [])
        XCTAssertEqual(toasts(effects), ["Call ended"])
        XCTAssertNil(alone.session)
    }

    func testTheAppMovesToItsOwnAddressAndNameOfThatServer() {
        var machine = talking()
        let gone = call(status: .ended, to: CallPeer(agentId: "front", name: "Global", environment: CallEnvironment(name: "Somewhere else", url: "https://mac.example.test:8443/"), ticket: ticket))
        let effects = machine.receive(.call(gone), now: at(30))
        quiet(effects)
        XCTAssertEqual(switches(effects), [CallServerSwitch(socket: macSocket, server: "Mac", agentId: "front", ticket: ticket, origin: "rvn", from: "Raven", to: "Global")])
        XCTAssertEqual(machine.session?.transfer?.line, "Raven left · Global · Mac joined")
        XCTAssertEqual(toasts(machine.tick(now: at(40))), ["The call did not reach Mac"])
    }

    func testAnAbandonedStartNeverEndsACallThatReachedTheAgentByATransfer() {
        var machine = CallMachine()
        _ = machine.connection(.open)
        _ = machine.receive(.snapshot(agents: crew, messages: [:]), now: t0)
        _ = machine.start(agentId: "eth", clientId: "k1", now: t0)
        _ = machine.hangUp(now: at(1))
        XCTAssertEqual(calls(machine.receive(.call(next), now: at(2))), [])
        XCTAssertEqual(calls(machine.receive(.message(callMessage(next, id: 8)), now: at(2.1))), [])
        let arriving = call("c6", agentId: "eth", from: CallOrigin(agentId: "front", name: "Global", environment: mac))
        XCTAssertEqual(calls(machine.receive(.call(arriving), now: at(2.2))), [])
        let own = call("c9", agentId: "eth")
        XCTAssertEqual(calls(machine.receive(.call(own), now: at(3))), [.callEnd(callId: "c9")])
    }

    func testAnotherDeviceTakingAnyLegOfTheCallReleasesIt() {
        var machine = talking()
        _ = machine.receive(.call(next), now: at(30))
        XCTAssertEqual(machine.moved(callId: "c5"), [])
        XCTAssertNotNil(machine.session)
        XCTAssertEqual(machine.receive(.callMoved(callId: "c7"), now: at(31)), [.closeMic, .stopPlayback, .toast("The call continues on another device")])
        XCTAssertNil(machine.session)
        XCTAssertEqual(calls(machine.receive(.call(call("c8", agentId: "eth", status: .ended, from: next.from)), now: at(40))), [])

        var current = talking()
        _ = current.receive(.call(next), now: at(30))
        XCTAssertEqual(current.moved(callId: "c8"), [.closeMic, .stopPlayback, .toast("The call continues on another device")])
        XCTAssertNil(current.session)

        var moving = talking()
        _ = moving.receive(.call(away), now: at(30))
        XCTAssertEqual(moving.moved(callId: "c5"), [])
        XCTAssertEqual(moving.moved(callId: "c7"), [.closeMic, .stopPlayback, .returnHome, .toast("The call continues on another device")])
        XCTAssertNil(moving.session)
    }

    func testTheLocalOrderTheServerSendsIsFollowedWithNoKindOnTheAudio() {
        var machine = talking()
        let token = machine.micToken
        _ = machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(20))
        let old = CallAudioHeader(callId: "c7", seq: 2, mime: "audio/mpeg", item: 1)
        XCTAssertEqual(machine.audio(old, Data([2]), now: at(20.1)), [.play(old, Data([2]), greeting: false)])
        let pair: JSONValue = ["from": peer(CallPeer(agentId: "rvn", name: "Raven")), "to": peer(CallPeer(agentId: "eth", name: "Ethflow"))]
        let leaving = Message(id: 20, agentId: "rvn", role: .system, kind: .notice, body: ["text": .string("Raven handed the call to Ethflow"), "transfer": pair], createdAt: started)
        let arriving = Message(id: 21, agentId: "eth", role: .system, kind: .notice, body: ["text": .string("Raven handed the call to Ethflow"), "transfer": pair], createdAt: started)
        XCTAssertEqual(machine.receive(.message(leaving), now: at(21)), [])
        XCTAssertEqual(machine.receive(.message(arriving), now: at(21)), [])
        XCTAssertEqual(machine.receive(.call(call()), now: at(22)), [])
        _ = machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(22))
        XCTAssertEqual(machine.session?.callId, "c7")
        let message = machine.receive(.message(callMessage(next, id: 22)), now: at(30))
        XCTAssertEqual(calls(message), [.callAccept(callId: "c8")])
        XCTAssertTrue(message.contains(.nextLeg))
        quiet(message)
        XCTAssertEqual(machine.receive(.call(next), now: at(30)), [])
        _ = machine.receive(.callPhase(callId: "c8", phase: .speaking), now: at(30.1))
        XCTAssertEqual(machine.receive(.message(callMessage(left)), now: at(30.2)), [])
        XCTAssertEqual(machine.receive(.call(left), now: at(30.2)), [])
        let first = CallAudioHeader(callId: "c8", seq: 1, mime: "audio/mpeg", item: 1)
        XCTAssertEqual(machine.audio(first, Data([1]), now: at(30.5)), [.play(first, Data([1]), greeting: false)])
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.session?.speaking, true)
        XCTAssertEqual(machine.session?.transfer?.line, "Raven left · Ethflow joined")
        let lines = [TranscriptLine(who: "agent", text: "Ethflow here", at: "")]
        _ = machine.receive(.call(call("c8", agentId: "eth", transcript: lines, from: next.from)), now: at(31))
        XCTAssertEqual(machine.session?.unspoken, [])
        _ = machine.playbackIdle()
        _ = machine.receive(.callPhase(callId: "c8", phase: .listening), now: at(32))
        let silent = lines + [TranscriptLine(who: "agent", text: "(link in chat)", at: "")]
        _ = machine.receive(.call(call("c8", agentId: "eth", transcript: silent, from: next.from)), now: at(33))
        XCTAssertEqual(machine.session?.unspoken, [1])
    }

    func testTheRemoteOrderTheServerSendsLinksTheLegByItsFrameBeforeTheAck() {
        var machine = talking()
        let token = machine.micToken
        let leaving = machine.receive(.message(callMessage(away)), now: at(30))
        XCTAssertEqual(switches(leaving).count, 1)
        quiet(leaving)
        XCTAssertEqual(machine.receive(.call(away), now: at(30)), [])
        _ = machine.connection(.offline)
        _ = machine.serverChanged(macSocket, now: at(30.2))
        _ = machine.connection(.open)
        let clientId = start(machine.receive(.snapshot(agents: [AgentView(id: "front", name: "Global")], messages: [:]), now: at(31)))
        XCTAssertEqual(machine.receive(.message(callMessage(landed, id: 3)), now: at(31.4)), [.arrived(macSocket)])
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.session?.moving, false)
        XCTAssertEqual(machine.receive(.call(landed), now: at(31.4)), [])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c9", phase: .thinking), now: at(31.5)), [])
        XCTAssertEqual(machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(31.6)), [])
        _ = machine.receive(.callPhase(callId: "c9", phase: .speaking), now: at(33))
        let first = CallAudioHeader(callId: "c9", seq: 1, mime: "audio/mpeg", item: 1)
        XCTAssertEqual(machine.audio(first, Data([1]), now: at(33.1)), [.play(first, Data([1]), greeting: false)])
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.session?.legs, ["c7"])
        XCTAssertEqual(machine.session?.transfer?.line, "Raven left · Global · Mac joined")
        let later = machine.tick(now: at(60))
        XCTAssertEqual(toasts(later), [])
        XCTAssertFalse(later.contains(.returnHome))
        XCTAssertNotNil(machine.session)
    }

    func testWordsSaidWhileMovingReachTheLegThatLinkedByItsFrame() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        let wav = Wav.encode([0.1])
        _ = machine.utterance(wav, now: at(30.4))
        _ = machine.connection(.offline)
        _ = machine.serverChanged(macSocket, now: at(30.5))
        _ = machine.connection(.open)
        _ = start(machine.receive(.snapshot(agents: [], messages: [:]), now: at(31)))
        XCTAssertEqual(machine.receive(.call(landed), now: at(31.4)), [.arrived(macSocket), .send(.callUtterance(callId: "c9", mime: Wav.mime), wav)])
        XCTAssertEqual(machine.session?.queued, 0)
    }
}
