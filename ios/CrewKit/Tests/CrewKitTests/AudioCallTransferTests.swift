import Foundation
import XCTest
@testable import CrewKit

final class AudioCallTransferTests: CallTransferCase {
    func testALocalTransferMovesTheSessionAndLeavesTheMicrophoneAndThePlayerAlone() {
        var machine = talking()
        let token = machine.micToken
        _ = machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(20))
        let effects = machine.receive(.call(next), now: at(30))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c8")])
        XCTAssertTrue(effects.contains(.nextLeg))
        quiet(effects)
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.session?.agentId, "eth")
        XCTAssertEqual(machine.session?.legs, ["c7"])
        XCTAssertEqual(machine.session?.moving, false)
        XCTAssertEqual(machine.session?.mic, .on)
        XCTAssertEqual(machine.session?.transfer, CallTransfer(from: "Raven", to: "Ethflow", agentId: "eth", at: at(30)))
        XCTAssertEqual(machine.session?.since, CrewDate.parse(started))
        XCTAssertNil(machine.phase)
    }

    func testTheOldLegsEndAndItsLateFramesNoLongerBelongToTheSession() {
        var machine = talking()
        _ = machine.receive(.call(next), now: at(30))
        XCTAssertEqual(machine.receive(.call(left), now: at(30.1)), [])
        XCTAssertEqual(machine.receive(.message(callMessage(left)), now: at(30.2)), [])
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(30.3)), [])
        XCTAssertNil(machine.phase)
        XCTAssertEqual(machine.receive(.callStopAudio(callId: "c7"), now: at(30.4)), [])
        XCTAssertEqual(machine.audio(CallAudioHeader(callId: "c7", seq: 9, mime: "audio/wav", kind: "reply"), Data([9])), [])
        XCTAssertNotNil(machine.session)
    }

    func testAfterTheTransferEverythingIsRoutedByTheNewCallId() {
        var machine = talking()
        _ = machine.receive(.call(next), now: at(30))
        let first = CallAudioHeader(callId: "c8", seq: 1, mime: "audio/wav", kind: "reply")
        XCTAssertEqual(machine.audio(first, Data([1]), now: at(31)), [.play(first, Data([1]), greeting: false)])
        XCTAssertEqual(machine.session?.speaking, true)
        _ = machine.playbackIdle()
        _ = machine.receive(.callPhase(callId: "c8", phase: .listening), now: at(32))
        XCTAssertEqual(machine.phase, .listening)
        XCTAssertEqual(machine.speechStarted(playing: false, now: at(33)), [.duck(false), .send(.callHearing(callId: "c8"), nil)])
        let wav = Wav.encode([0.3])
        XCTAssertEqual(calls(machine.utterance(wav, now: at(34))), [.callUtterance(callId: "c8", mime: Wav.mime)])
        XCTAssertEqual(machine.speechStarted(playing: true, now: at(35)), [.stopPlayback, .send(.callBargeIn(callId: "c8"), nil)])
        XCTAssertEqual(machine.receive(.callStopAudio(callId: "c8"), now: at(36)), [.stopPlayback])
        XCTAssertEqual(calls(machine.hangUp(now: at(40))), [.callEnd(callId: "c8")])
        XCTAssertNil(machine.session)
    }

    func testTheOldLegEndingFirstMovesTheSessionToo() {
        var machine = talking()
        let token = machine.micToken
        let effects = machine.receive(.call(left), now: at(30))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c8")])
        XCTAssertTrue(effects.contains(.nextLeg))
        quiet(effects)
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.session?.agentId, "eth")
        XCTAssertEqual(machine.session?.transfer, CallTransfer(from: "Raven", to: "Ethflow", agentId: "eth", at: at(30)))
        XCTAssertEqual(machine.receive(.call(next), now: at(30.1)), [])
        XCTAssertEqual(machine.receive(.message(callMessage(next, id: 8)), now: at(30.2)), [])
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.session?.legs, ["c7"])
        let first = CallAudioHeader(callId: "c8", seq: 1, mime: "audio/wav", kind: "reply")
        XCTAssertEqual(machine.audio(first, Data([1])), [.play(first, Data([1]), greeting: false)])
    }

    func testTheTransferIsFollowedFromACallMessageAsWell() {
        var machine = talking()
        let effects = machine.receive(.message(callMessage(next, id: 8)), now: at(30))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c8")])
        quiet(effects)
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.receive(.call(next), now: at(30.1)), [])
    }

    func testNamesComeFromTheAgentListThenTheFrameThenTheId() {
        var machine = talking()
        _ = machine.receive(.agent(AgentView(id: "eth", name: "Ethan")), now: at(10))
        _ = machine.receive(.call(next), now: at(30))
        XCTAssertEqual(machine.session?.transfer?.line, "Raven left · Ethan joined")

        var unknown = talking()
        let stranger = call("c8", agentId: "new", from: CallOrigin(agentId: "rvn", name: "Raven", callId: "c7"))
        _ = unknown.receive(.call(stranger), now: at(30))
        XCTAssertEqual(unknown.session?.transfer?.line, "Raven left · new joined")
        _ = unknown.receive(.call(call(status: .ended, to: CallPeer(agentId: "new", name: "Voice chat", callId: "c8"))), now: at(30.1))
        XCTAssertEqual(unknown.session?.transfer?.line, "Raven left · Voice chat joined")
        XCTAssertEqual(unknown.session?.transfer?.at, at(30))

        var bare = CallMachine()
        _ = bare.connection(.open)
        _ = bare.start(agentId: "rvn", clientId: "k1", now: t0)
        _ = bare.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(0.3))
        _ = bare.receive(.call(call(status: .ended, to: CallPeer(agentId: "eth", name: "Ethflow", callId: "c8"))), now: at(30))
        XCTAssertEqual(bare.session?.transfer?.line, "rvn left · Ethflow joined")
    }

    func testNothingOfTheOldLegIsReplayedOrSentToTheNewOne() {
        var machine = talking()
        let heard = [TranscriptLine(who: "agent", text: "Hello", at: ""), TranscriptLine(who: "andrei", text: "Hi", at: ""), TranscriptLine(who: "agent", text: "(details in chat)", at: "")]
        _ = machine.receive(.call(call(transcript: heard)), now: at(10))
        XCTAssertEqual(machine.session?.unspoken, [2])
        let samples = [Float](repeating: 0.25, count: SpeechAudio.frameSamples)
        XCTAssertEqual(machine.speechFrames(samples, first: true, streamId: "s1"), [])
        _ = machine.utterance(Wav.encode([0.1]), now: at(28))
        XCTAssertEqual(machine.speechFrames(samples, first: true, streamId: "s2"), [])
        let effects = machine.receive(.call(next), now: at(30))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c8")])
        XCTAssertEqual(machine.session?.unspoken, [])
        XCTAssertEqual(machine.speechFrames(samples + samples + samples + samples, first: false), [])
        let wav = Wav.encode([0.3])
        XCTAssertEqual(machine.utterance(wav, now: at(31)), [.send(.callUtterance(callId: "c8", mime: Wav.mime), wav)])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c8", phase: .thinking), now: at(40)), [])
        let reply = CallAudioHeader(callId: "c8", seq: 1, mime: "audio/mpeg")
        XCTAssertEqual(machine.audio(reply, Data([1]), now: at(41)), [.play(reply, Data([1]), greeting: false)])
        _ = machine.receive(.callPhase(callId: "c8", phase: .speaking), now: at(42))
        let spoken = CallAudioHeader(callId: "c8", seq: 2, mime: "audio/wav", kind: "reply")
        _ = machine.audio(spoken, Data([2]), now: at(42.1))
        let lines = [TranscriptLine(who: "agent", text: "I am with you", at: "")]
        _ = machine.receive(.call(call("c8", agentId: "eth", transcript: lines, from: next.from)), now: at(43))
        XCTAssertEqual(machine.session?.unspoken, [])
        let silent = lines + [TranscriptLine(who: "agent", text: "(link in chat)", at: "")]
        _ = machine.receive(.call(call("c8", agentId: "eth", transcript: silent, from: next.from)), now: at(44))
        XCTAssertEqual(machine.session?.unspoken, [1])
    }

    func testWhatWasSaidOfflineBeforeTheTransferGoesToTheNewLeg() {
        var machine = talking()
        _ = machine.connection(.connecting)
        let wav = Wav.encode([0.4])
        _ = machine.utterance(wav, now: at(20))
        XCTAssertEqual(machine.session?.queued, 1)
        _ = machine.connection(.open)
        let effects = machine.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(left)], "eth": [callMessage(next, id: 8)]]), now: at(30))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c8"), .callUtterance(callId: "c8", mime: Wav.mime)])
        quiet(effects)
        XCTAssertEqual(machine.session?.callId, "c8")
        XCTAssertEqual(machine.session?.agentId, "eth")
        XCTAssertEqual(machine.session?.queued, 0)
        let later = machine.receive(.call(call("c8", agentId: "eth", status: .ended)), now: at(60))
        XCTAssertEqual(toasts(later), ["Call ended"])
    }

    func testAChainOfTransfersIsFollowedLegByLeg() {
        var machine = talking()
        let token = machine.micToken
        _ = machine.receive(.call(next), now: at(30))
        _ = machine.receive(.call(left), now: at(30.1))
        let third = call("c9", agentId: "hb", from: CallOrigin(agentId: "eth", name: "Ethflow", callId: "c8"))
        let effects = machine.receive(.call(third), now: at(50))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c9")])
        XCTAssertTrue(effects.contains(.nextLeg))
        quiet(effects)
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.session?.agentId, "hb")
        XCTAssertEqual(machine.session?.legs, ["c7", "c8"])
        XCTAssertEqual(machine.session?.transfer, CallTransfer(from: "Ethflow", to: "HeartBit", agentId: "hb", at: at(50)))
        XCTAssertEqual(machine.session?.since, CrewDate.parse(started))
        let gone = call("c8", agentId: "eth", status: .ended, from: next.from, to: CallPeer(agentId: "hb", name: "HeartBit", callId: "c9"))
        XCTAssertEqual(machine.receive(.call(gone), now: at(50.1)), [])
        XCTAssertEqual(calls(machine.utterance(Wav.encode([0.2]), now: at(51))), [.callUtterance(callId: "c9", mime: Wav.mime)])
        let ended = machine.receive(.call(call("c9", agentId: "hb", status: .ended, from: third.from)), now: at(60))
        XCTAssertTrue(ended.contains(.closeMic))
        XCTAssertTrue(ended.contains(.endTone))
        XCTAssertEqual(toasts(ended), ["Call ended"])
        XCTAssertNil(machine.session)
    }

    func testAChainSeenAllAtOnceAfterAReconnectEndsOnItsLastLeg() {
        var machine = talking()
        _ = machine.connection(.connecting)
        _ = machine.connection(.open)
        let middle = call("c8", agentId: "eth", status: .ended, from: next.from, to: CallPeer(agentId: "hb", name: "HeartBit", callId: "c9"))
        let last = call("c9", agentId: "hb", from: CallOrigin(agentId: "eth", name: "Ethflow", callId: "c8"))
        let effects = machine.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(left)], "eth": [callMessage(middle, id: 8)], "hb": [callMessage(last, id: 9)]]), now: at(70))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c9")])
        quiet(effects)
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.session?.agentId, "hb")
        XCTAssertEqual(machine.session?.legs, ["c7", "c8"])
        XCTAssertEqual(machine.session?.transfer?.line, "Ethflow left · HeartBit joined")

        var over = talking()
        _ = over.connection(.connecting)
        _ = over.connection(.open)
        let done = call("c8", agentId: "eth", status: .ended, from: next.from)
        let closed = over.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(left)], "eth": [callMessage(done, id: 8)]]), now: at(70))
        XCTAssertTrue(closed.contains(.closeMic))
        XCTAssertEqual(toasts(closed), ["The call dropped"])
        XCTAssertNil(over.session)
    }

    func testACallThatIsNotTheNextLegOfThisOneChangesNothing() {
        var machine = talking()
        let other = call("c8", agentId: "eth", from: CallOrigin(agentId: "hb", name: "HeartBit", callId: "c5"))
        XCTAssertEqual(machine.receive(.call(other), now: at(30)), [])
        XCTAssertEqual(machine.session?.callId, "c7")
        XCTAssertNil(machine.session?.transfer)
        let ringing = CallView(id: "c9", agentId: "hb", direction: .outgoing, status: .ringing, startedAt: started, from: CallOrigin(agentId: "rvn", name: "Raven", callId: "c7"))
        XCTAssertEqual(machine.receive(.call(ringing), now: at(31)), [])
        XCTAssertEqual(machine.session?.callId, "c7")
        let plain = machine.receive(.call(call(status: .ended)), now: at(40))
        XCTAssertTrue(plain.contains(.endTone))
        XCTAssertEqual(toasts(plain), ["Call ended"])
    }

    func testARemoteTransferKeepsTheMicrophoneAndAsksForTheOtherServer() {
        var machine = talking()
        let token = machine.micToken
        let effects = machine.receive(.call(away), now: at(30))
        XCTAssertEqual(calls(effects), [])
        quiet(effects)
        XCTAssertTrue(effects.contains(.nextLeg))
        XCTAssertEqual(switches(effects), [CallServerSwitch(socket: macSocket, server: "Mac", agentId: "front", ticket: ticket, origin: "rvn", from: "Raven", to: "Global")])
        XCTAssertEqual(machine.micToken, token)
        let session = try! XCTUnwrap(machine.session)
        XCTAssertNil(session.callId)
        XCTAssertEqual(session.agentId, "front")
        XCTAssertEqual(session.moving, true)
        XCTAssertEqual(session.legs, ["c7"])
        XCTAssertEqual(session.mic, .on)
        XCTAssertEqual(session.transfer, CallTransfer(from: "Raven", to: "Global", agentId: "front", server: "Mac", at: at(30), arrived: false))
        XCTAssertEqual(session.since, CrewDate.parse(started))
        XCTAssertEqual(CallStagePhase.of(session, phase: nil, offline: true), .joining)
        XCTAssertEqual(CallStagePhase.of(session, phase: nil, offline: false), .joining)
        XCTAssertEqual(machine.receive(.message(callMessage(away)), now: at(30.05)), [])
        XCTAssertEqual(machine.audio(CallAudioHeader(callId: "c7", seq: 9, mime: "audio/wav", kind: "reply"), Data([9])), [])
    }

    func testTheCallStartsOnTheOtherServerAfterItsSnapshotAndLinksOnTheAck() {
        var machine = talking()
        let token = machine.micToken
        _ = machine.receive(.call(away), now: at(30))
        XCTAssertEqual(machine.connection(.offline), [])
        XCTAssertEqual(machine.serverChanged(macSocket, now: at(30.1)), [])
        XCTAssertEqual(machine.connection(.connecting), [])
        XCTAssertEqual(machine.connection(.open), [])
        XCTAssertEqual(machine.tick(now: at(30.5)), [])
        let synced = machine.receive(.snapshot(agents: [AgentView(id: "front", name: "Global")], messages: [:]), now: at(31))
        quiet(synced)
        let clientId = start(synced)
        XCTAssertNotNil(machine.session)
        XCTAssertEqual(machine.session?.moving, true)
        let linked = machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(31.2))
        XCTAssertEqual(calls(linked), [])
        quiet(linked)
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.session?.agentId, "front")
        XCTAssertEqual(machine.session?.moving, false)
        XCTAssertEqual(machine.session?.legs, ["c7"])
        XCTAssertEqual(machine.session?.transfer?.line, "Raven left · Global · Mac joined")
        XCTAssertEqual(machine.receive(.call(landed), now: at(31.3)), [])
        XCTAssertEqual(machine.tick(now: at(60)), [])
        let first = CallAudioHeader(callId: "c9", seq: 1, mime: "audio/wav", kind: "reply")
        XCTAssertEqual(machine.audio(first, Data([1]), now: at(61)), [.play(first, Data([1]), greeting: false)])
        let ended = machine.receive(.call(call("c9", agentId: "front", status: .ended)), now: at(90))
        XCTAssertEqual(toasts(ended), ["Call ended"])
        XCTAssertNil(machine.session)
    }

    func testTheNewLegsFrameLinksTheCallWhenItComesBeforeTheAck() {
        var machine = talking()
        let clientId = arrived(&machine)
        XCTAssertEqual(machine.receive(.call(landed), now: at(31.1)), [.arrived(macSocket)])
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.session?.moving, false)
        XCTAssertEqual(machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(31.2)), [])
        XCTAssertEqual(machine.tick(now: at(60)), [])
        XCTAssertNotNil(machine.session)
    }

    func testWordsSaidWhileMovingWaitForTheNewLegAndNeverNameTheOldCall() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        let one = Wav.encode([0.1])
        let two = Wav.encode([0.2])
        XCTAssertEqual(machine.speechMaybe(playing: true, now: at(30.2)), [])
        XCTAssertEqual(machine.speechStarted(playing: true, now: at(30.3)), [])
        XCTAssertEqual(machine.speechFrames([Float](repeating: 0.2, count: 2000), first: true, streamId: "s1"), [])
        XCTAssertEqual(machine.utterance(one, now: at(30.4)), [])
        _ = machine.connection(.offline)
        _ = machine.serverChanged(macSocket, now: at(30.5))
        XCTAssertEqual(machine.utterance(two, now: at(30.6)), [])
        XCTAssertEqual(machine.session?.queued, 2)
        _ = machine.connection(.open)
        let clientId = start(machine.receive(.snapshot(agents: [], messages: [:]), now: at(31)))
        XCTAssertEqual(machine.session?.queued, 2)
        let linked = machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(31.2))
        XCTAssertEqual(linked, [.arrived(macSocket), .send(.callUtterance(callId: "c9", mime: Wav.mime), one), .send(.callUtterance(callId: "c9", mime: Wav.mime), two)])
        XCTAssertEqual(machine.session?.queued, 0)
    }

    func testNothingStartsBeforeTheOtherServerIsTheOneConnected() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        let stale = machine.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(away)]]), now: at(30.2))
        XCTAssertEqual(calls(stale), [])
        quiet(stale)
        XCTAssertNotNil(machine.session)
        _ = machine.connection(.connecting)
        _ = machine.connection(.open)
        let again = machine.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(away)]]), now: at(30.6))
        XCTAssertEqual(calls(again), [])
        quiet(again)
        XCTAssertNotNil(machine.session)
        let lookalike = CallView(id: "c5", agentId: "front", direction: .incoming, status: .active, startedAt: started)
        XCTAssertEqual(machine.receive(.call(lookalike), now: at(30.7)), [])
        XCTAssertNil(machine.session?.callId)
        _ = machine.connection(.offline)
        XCTAssertEqual(machine.serverChanged(URL(string: "wss://home.example.test/ws")!, now: at(30.8)), [])
        _ = machine.connection(.open)
        let wrong = machine.receive(.snapshot(agents: [], messages: [:]), now: at(31))
        XCTAssertEqual(calls(wrong), [])
        quiet(wrong)
        XCTAssertEqual(machine.tick(now: at(39.9)), [])
        let failed = machine.tick(now: at(40))
        XCTAssertEqual(toasts(failed), ["The call did not reach Mac"])
        XCTAssertTrue(failed.contains(.returnHome))
        XCTAssertNil(machine.session)
    }

    func testTheMoveGivesUpWhenNoAckComesIn10sThenWaits3sMoreForItAndEndsThatCall() {
        var machine = talking()
        let clientId = arrived(&machine)
        XCTAssertEqual(machine.tick(now: at(40.9)), [])
        XCTAssertNotNil(machine.session)
        let failed = machine.tick(now: at(41))
        XCTAssertEqual(failed, [.awaitDeparture(at(44)), .closeMic, .stopPlayback, .toast("The call did not reach Mac")])
        XCTAssertNil(machine.session)
        XCTAssertEqual(machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(42)), [.send(.callEnd(callId: "c9"), nil), .returnHome])

        var silent = talking()
        _ = arrived(&silent)
        _ = silent.tick(now: at(41))
        XCTAssertEqual(silent.departureDue(now: at(43.9)), [])
        XCTAssertEqual(silent.departureDue(now: at(44)), [.returnHome])
        XCTAssertEqual(silent.departureDue(now: at(45)), [])
    }

    func testTheMoveGivesUpWhenTheOtherServerRefuses() {
        var machine = talking()
        let clientId = arrived(&machine)
        let refused = machine.receive(.ack(clientId: clientId, callId: nil, error: "Unknown agent"), now: at(31.2))
        XCTAssertEqual(refused, [.closeMic, .stopPlayback, .returnHome, .toast("The call did not reach Mac")])
        XCTAssertNil(machine.session)
        XCTAssertEqual(machine.tick(now: at(60)), [])
    }

    func testAReconnectBeforeTheAckSendsTheSameStartAgain() {
        var machine = talking()
        let clientId = arrived(&machine)
        _ = machine.connection(.connecting)
        XCTAssertNotNil(machine.session)
        _ = machine.connection(.open)
        let again = machine.receive(.snapshot(agents: [], messages: [:]), now: at(35))
        XCTAssertEqual(calls(again), [.callStart(agentId: "front", clientId: clientId, ticket: ticket)])
        XCTAssertEqual(machine.tick(now: at(40.9)), [])
        XCTAssertEqual(toasts(machine.tick(now: at(41))), ["The call did not reach Mac"])
    }

    func testAServerThatIsAlreadyTheOneConnectedStartsTheCallAtOnce() {
        var machine = talking()
        _ = machine.receive(.call(away), now: at(30))
        let clientId = start(machine.serverChanged(macSocket, now: at(30.1)))
        XCTAssertEqual(machine.serverChanged(macSocket, now: at(30.2)), [])
        _ = machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(30.3))
        XCTAssertEqual(machine.session?.callId, "c9")
    }

    func testAfterArrivingTheCallCanBeHandedOnAndBack() {
        var machine = talking()
        let clientId = arrived(&machine)
        _ = machine.receive(.ack(clientId: clientId, callId: "c9", error: nil), now: at(31.2))
        _ = machine.receive(.agent(AgentView(id: "notes", name: "Notes")), now: at(32))
        let onward = call("c10", agentId: "notes", from: CallOrigin(agentId: "front", name: "Global", callId: "c9"))
        let effects = machine.receive(.call(onward), now: at(50))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c10")])
        quiet(effects)
        XCTAssertEqual(machine.session?.legs, ["c7", "c9"])
        XCTAssertEqual(machine.session?.transfer, CallTransfer(from: "Global", to: "Notes", agentId: "notes", at: at(50)))
        XCTAssertEqual(machine.session?.since, CrewDate.parse(started))
        let back = call("c10", agentId: "notes", status: .ended, to: CallPeer(agentId: "rvn", name: "Raven", environment: work, ticket: "0a1b2c3d"))
        let home = machine.receive(.call(back), now: at(80))
        quiet(home)
        XCTAssertEqual(switches(home), [CallServerSwitch(socket: workSocket, server: "Work", agentId: "rvn", ticket: "0a1b2c3d", origin: "notes", from: "Notes", to: "Raven")])
        XCTAssertEqual(machine.session?.legs, ["c7", "c9", "c10"])
        XCTAssertEqual(machine.session?.transfer?.line, "Notes · Mac left · Raven · Work joined")
    }
}
