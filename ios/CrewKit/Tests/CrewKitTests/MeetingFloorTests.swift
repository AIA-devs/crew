import Foundation
import XCTest
@testable import CrewKit

final class MeetingFloorTests: CallTransferCase {
    private func floorCall(_ version: Int) -> CallView {
        var entry = call()
        let speaker = RoomSeat(agentId: "rvn", name: version == 1 ? "Raven" : "Lab", environment: version == 1 ? nil : mac, state: .here)
        entry.room = [speaker]
        entry.floor = MeetingFloor(roomId: entry.id, floorVersion: version, revision: version + 1, activeSpeaker: speaker, participants: [speaker])
        return entry
    }

    func testOnlyTheLocalSpeakerGetsTheLiveChatIndicator() {
        var state = CrewState()
        state.apply(.snapshot(agents: crew, messages: [:]))
        state.apply(.call(floorCall(1)))
        XCTAssertTrue(state.isInCall(agentId: "rvn"))
        var next = floorCall(2)
        let bird = RoomSeat(agentId: "eth", name: "Ethflow", state: .here)
        next.floor?.activeSpeaker = bird
        next.floor?.participants = [bird]
        state.apply(.call(next))
        XCTAssertEqual(state.agentRows().filter { $0.dot == .call }.map(\.id), ["eth"])
        XCTAssertEqual(state.statusLine(agentId: "eth")?.text, "In a call")
        XCTAssertFalse(state.isInCall(agentId: "rvn"))
        XCTAssertEqual(state.calls[next.id]?.agentId, "rvn")
        state.apply(.call(floorCall(3)))
        XCTAssertFalse(state.agentRows().contains { $0.dot == .call })
    }

    func testSpokenSwitchDoesNotBargeIntoTheNextBirdWhenTheHostWasSpeaking() throws {
        var machine = talking()
        var state = CrewState()
        let host = floorCall(1)
        let guest = floorCall(2)
        let token = machine.micToken
        for frame in [ServerFrame.call(host), .callPhase(callId: host.id, phase: .speaking)] {
            _ = machine.receive(frame, now: at(1))
            state.apply(frame)
        }
        let changed = machine.receive(.call(guest), now: at(2))
        state.apply(.call(guest))
        XCTAssertTrue(changed.contains(.stopPlayback))
        XCTAssertTrue(switches(changed).isEmpty)
        XCTAssertEqual(machine.micToken, token)
        XCTAssertEqual(machine.phase, .listening)
        XCTAssertEqual(CallStagePhase.of(try XCTUnwrap(machine.session), phase: machine.phase, offline: false), .listening)
        XCTAssertEqual(state.phases[host.id], .listening)
        XCTAssertEqual(machine.presentationRoute?.presenter.environment, mac)
        let start = calls(machine.speechStarted(playing: false, now: at(3)))
        guard case .meetingSpeech(_, let stream, false)? = start.first else { return XCTFail("Should be hearing, got \(start)") }
        _ = machine.speechFrames([0.1], first: true)
        XCTAssertEqual(calls(machine.utterance(Data([4]), now: at(4))), [
            .callStream(callId: host.id, stream: stream, floorVersion: 2),
            .meetingUtterance(callId: host.id, stream: stream, floorVersion: 2)
        ])
        var reply = CallAudioHeader(callId: host.id, seq: 2, mime: "audio/wav", kind: "reply", floorVersion: 2, speaker: host.floor?.activeSpeaker)
        XCTAssertTrue(machine.audio(reply, Data([1])).isEmpty)
        reply.speaker = guest.floor?.activeSpeaker
        XCTAssertTrue(machine.audio(reply, Data([2])).contains(.play(reply, Data([2]), greeting: false)))
        XCTAssertEqual(machine.session?.speaking, true)
        var raised = guest
        raised.floor?.revision += 1
        raised.floor?.participants.append(RoomSeat(agentId: "eth", name: "Ethflow", state: .left, handRaised: true, handOrder: 1))
        quiet(machine.receive(.call(raised), now: at(5)))
        XCTAssertEqual(machine.session?.speaking, true)
    }

    func testHostChatCanAnnounceTheSwitchWithoutOverwritingLiveGuestCaptions() throws {
        var machine = talking()
        var state = CrewState()
        let host = ServerFrame.call(floorCall(1))
        _ = machine.receive(host, now: at(1))
        state.apply(host)
        var guest = floorCall(2)
        var message = callMessage(guest)
        var body = try XCTUnwrap(message.body.objectValue)
        body["floor"] = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(guest.floor))
        message.body = .object(body)
        let announced = machine.receive(.message(message), now: at(2))
        state.apply(.message(message))
        XCTAssertTrue(announced.contains(.stopPlayback))
        XCTAssertEqual(machine.presentationRoute?.presenter.environment, mac)
        XCTAssertEqual(state.calls[guest.id]?.floor, guest.floor)
        let header = CallAudioHeader(callId: guest.id, seq: 3, mime: "audio/wav", kind: "reply", floorVersion: 2, speaker: guest.floor?.activeSpeaker)
        XCTAssertTrue(machine.audio(header, Data([1])).contains(.play(header, Data([1]), greeting: false)))
        guest.transcript = [TranscriptLine(who: "agent", text: "Guest only", at: "", speaker: guest.floor?.activeSpeaker, floorVersion: 2)]
        var hostRow = message
        body["transcript"] = [["who": "agent", "text": "Host only", "at": ""]]
        hostRow.body = .object(body)
        for frame in [ServerFrame.call(guest), .message(hostRow), .snapshot(agents: crew, messages: ["rvn": [message]])] {
            quiet(machine.receive(frame, now: at(3)))
            state.apply(frame, refresh: true)
            XCTAssertEqual(machine.calls[guest.id]?.transcript, guest.transcript)
            XCTAssertEqual(state.calls[guest.id]?.transcript, guest.transcript)
            XCTAssertEqual(machine.session?.unspoken, [])
        }
        XCTAssertEqual(CachedCrew(state: state).restored().calls[guest.id]?.transcript, [])
    }

    func testVoiceSwitchKeepsEarlierAudioAndCaptionsWithTheirOwnSpeaker() throws {
        var machine = talking()
        var host = floorCall(1)
        host.transcript = [TranscriptLine(who: "andrei", text: "Connect me to Lab", at: "", speaker: host.floor?.activeSpeaker, floorVersion: 1)]
        _ = machine.receive(.call(host), now: at(1))
        _ = machine.audio(CallAudioHeader(callId: host.id, seq: 2, mime: "audio/wav", kind: "reply", floorVersion: 1), Data([1]))
        var guest = floorCall(2)
        guest.transcript = host.transcript
        _ = machine.receive(.call(guest), now: at(2))
        XCTAssertTrue(MeetingLayout.captions(guest.transcript, unspoken: [], anchorName: "Raven", floor: guest.floor).isEmpty)
        guest.transcript.append(TranscriptLine(who: "agent", text: "Here", at: "", speaker: guest.floor?.activeSpeaker, floorVersion: 2))
        _ = machine.receive(.call(guest), now: at(3))
        let session = try XCTUnwrap(machine.session)
        XCTAssertEqual(session.unspoken, [1])
        let lines = MeetingLayout.captions(guest.transcript, unspoken: session.unspoken, anchorName: "Raven", floor: guest.floor)
        XCTAssertEqual(lines.map(\.who), ["Lab · Mac"])
        XCTAssertEqual(lines.map(\.heard), [false])
        XCTAssertEqual(machine.calls[host.id]?.transcript.count, 2)
    }

    func testRejoiningAMeetingBindsCaptureBeforeTheFirstServerReply() {
        var machine = CallMachine()
        _ = machine.connection(.open)
        _ = machine.receive(.snapshot(agents: crew, messages: [:]), now: at(0))
        _ = machine.rejoin(floorCall(2), now: at(1))
        _ = machine.speechStarted(playing: false, now: at(2))
        _ = machine.speechFrames([0.1], first: true, streamId: "immediate")
        XCTAssertEqual(calls(machine.utterance(Data([1]), now: at(3))), [
            .callStream(callId: "c7", stream: "immediate", floorVersion: 2),
            .meetingUtterance(callId: "c7", stream: "immediate", floorVersion: 2)
        ])
        _ = machine.connection(.offline)
        _ = machine.utterance(Data([2]), now: at(4))
        XCTAssertTrue(voices(machine.hangUp(now: at(5))).isEmpty)
    }

    func testSwitchPreservesCaptureAndRejectsLateAudioAndFloorFrames() throws {
        var machine = talking()
        let token = machine.micToken
        _ = machine.receive(.call(floorCall(1)), now: at(1))
        _ = machine.press(key: "mac", name: "Lab", to: .agent("eth"), clientId: "p", now: at(2))
        let effects = machine.receive(.call(floorCall(2)), now: at(3))
        XCTAssertNil(machine.press)
        XCTAssertEqual(machine.session?.callId, "c7")
        XCTAssertEqual(machine.micToken, token)
        XCTAssertTrue(effects.contains(.stopPlayback))
        XCTAssertFalse(effects.contains(.closeMic))
        XCTAssertTrue(switches(effects).isEmpty)
        _ = machine.receive(.call(floorCall(1)), now: at(4))
        XCTAssertEqual(machine.calls["c7"]?.floor?.activeSpeaker.environment, mac)
        let old = CallAudioHeader(callId: "c7", seq: 9, mime: "audio/wav", floorVersion: 1)
        XCTAssertTrue(machine.audio(old, Data([1])).isEmpty)
        let new = CallAudioHeader(callId: "c7", seq: 10, mime: "audio/wav", kind: "reply", floorVersion: 2)
        XCTAssertTrue(machine.audio(new, Data([2])).contains { if case .play = $0 { return true }; return false })
        let json = try JSONEncoder().encode(floorCall(2))
        XCTAssertEqual(try JSONDecoder().decode(CallView.self, from: json).floor, floorCall(2).floor)
    }

    func testSpeechIsTiedToItsOriginalSpeakerAndOfflineWordsForAnotherServerNeverFallBackToTheAnchor() {
        var machine = talking()
        _ = machine.receive(.call(floorCall(1)), now: at(1))
        _ = machine.speechStarted(playing: false, now: at(2))
        _ = machine.speechFrames([0.1], first: true, streamId: "phrase")
        _ = machine.receive(.call(floorCall(2)), now: at(3))
        let sound = PhraseSound(level: -31, usual: -20, background: -44, voices: 0.25, voiced: true)
        let sent = calls(machine.utterance(Data([4]), sound: sound, now: at(4)))
        XCTAssertEqual(sent, [
            .callStream(callId: "c7", stream: "phrase", floorVersion: 1),
            .meetingUtterance(callId: "c7", stream: "phrase", floorVersion: 1, sound: sound)
        ])
        XCTAssertEqual(sent.first?.encoded(), #"{"callId":"c7","floorVersion":1,"stream":"phrase","t":"call.stream"}"#)
        XCTAssertEqual(sent.last?.encoded(), #"{"callId":"c7","floorVersion":1,"mime":"audio/wav","sound":{"background":-44,"level":-31,"usual":-20,"voiced":true,"voices":0.25},"stream":"phrase","t":"call.utterance"}"#)
        _ = machine.connection(.offline)
        _ = machine.utterance(Data([5]), now: at(5))
        let effects = machine.hangUp(now: at(6))
        XCTAssertEqual(voices(effects), [])
        XCTAssertEqual(toasts(effects), ["What you said offline was not sent. Please say it again."])
    }

    func testOfflineWordsOfAMeetingThatNeverMovedGoToItsBirdWhenItDropsAndWhenHeHangsUp() {
        for hangsUp in [true, false] {
            var machine = talking()
            _ = machine.receive(.call(floorCall(1)), now: at(1))
            _ = machine.connection(.offline)
            _ = machine.speechStarted(playing: false, now: at(2))
            _ = machine.utterance(Data([5]), now: at(3))
            let effects = hangsUp ? machine.hangUp(now: at(4)) : ended(&machine)
            XCTAssertEqual(voices(effects), [["rvn": Data([5])]])
            XCTAssertEqual(toasts(effects), [hangsUp ? "What you said offline will be sent as a message" : "The call dropped. What you said was sent as a message."])
        }
    }

    func testOfflineWordsAfterAMoveGoToTheBirdThatHadTheFloorAndHeIsToldWhatWasNotSent() {
        var machine = talking()
        _ = machine.receive(.call(floorCall(1)), now: at(1))
        _ = machine.speechStarted(playing: false, now: at(2))
        var moved = floorCall(2)
        let next = RoomSeat(agentId: "eth", name: "Ethflow", state: .here)
        moved.floor = MeetingFloor(roomId: moved.id, floorVersion: 2, revision: 3, activeSpeaker: next, participants: [next])
        _ = machine.receive(.call(moved), now: at(3))
        _ = machine.connection(.offline)
        _ = machine.utterance(Data([1]), now: at(4))
        _ = machine.speechStarted(playing: false, now: at(5))
        _ = machine.utterance(Data([2]), now: at(6))
        var unsure = machine
        let effects = ended(&machine)
        XCTAssertEqual(voices(effects), [["rvn": Data([1])], ["eth": Data([2])]])
        XCTAssertEqual(toasts(effects), ["The call dropped. What you said was sent as a message."])
        unsure.buffered.removeFirst()
        moved.floor?.pendingSpeaker = RoomSeat(agentId: "hb", name: "HeartBit", state: .here)
        moved.floor?.pendingVersion = 3
        moved.floor?.revision = 4
        _ = unsure.receive(.call(moved), now: at(7))
        _ = unsure.speechStarted(playing: false, now: at(8))
        _ = unsure.connection(.offline)
        _ = unsure.utterance(Data([3]), now: at(9))
        let partly = ended(&unsure)
        XCTAssertEqual(voices(partly), [["eth": Data([2])]])
        XCTAssertEqual(toasts(partly), ["The call dropped. Some of what you said was not sent. Please say it again."])
    }

    func testWhatHeSaysWhileTheAppComesBackWaitsUntilItKnowsWhetherTheCallGoesOn() {
        for goesOn in [true, false] {
            var machine = talking()
            _ = machine.receive(.call(floorCall(1)), now: at(1))
            _ = machine.connection(.offline)
            let wav: Data = Wav.encode([Float](repeating: 0.2, count: 160))
            for _ in 1...7 { _ = machine.utterance(wav, now: at(2)) }
            _ = machine.connection(.open)
            XCTAssertEqual(calls(machine.utterance(wav, now: at(3))), [])
            let effects = machine.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(call(status: goesOn ? .active : .ended))]]), now: at(4))
            let sent = calls(effects)
            if goesOn {
                XCTAssertEqual(sent.first, .callAccept(callId: "c7"))
                XCTAssertEqual(sent.count, 7)
                XCTAssertEqual(toasts(effects), ["Some of what you said offline was not sent. Please say it again."])
                XCTAssertEqual(calls(machine.utterance(Data([9]), now: at(5))).count, 1)
            } else {
                XCTAssertEqual(sent, [])
                XCTAssertEqual(voices(effects).flatMap(\.keys), ["rvn"])
                XCTAssertEqual(toasts(effects), ["The call dropped. Some of what you said was not sent. Please say it again."])
            }
        }
    }

    private func voices(_ effects: [CallEffect]) -> [[String: Data]] {
        effects.compactMap { if case .sendVoice(let agentId, _, let data) = $0 { return [agentId: data] }; return nil }
    }

    private func ended(_ machine: inout CallMachine) -> [CallEffect] {
        _ = machine.connection(.open)
        return machine.receive(.snapshot(agents: crew, messages: ["rvn": [callMessage(call(status: .ended))]]), now: at(60))
    }

    func testReconnectKeepsTheNewestSpeakerAndTheOriginalStreamOfABufferedPhrase() {
        var machine = talking()
        var state = CrewState()
        let current = ServerFrame.call(floorCall(2))
        _ = machine.receive(current, now: at(1))
        state.apply(current)
        _ = machine.speechStarted(playing: false, now: at(2))
        let chunk = [Float](repeating: 0.1, count: CallMachine.streamChunkSamples)
        XCTAssertEqual(calls(machine.speechFrames(chunk, first: true, streamId: "partial")), [
            .callStream(callId: "c7", stream: "partial", floorVersion: 2)
        ])
        _ = machine.connection(.offline)
        _ = machine.speechFrames([0.1], first: false)
        _ = machine.utterance(Data([4]), now: at(3))
        _ = machine.connection(.open)
        let snapshot = ServerFrame.snapshot(agents: crew, messages: ["rvn": [callMessage(call())]])
        state.apply(snapshot)
        XCTAssertEqual(state.calls["c7"]?.floor?.activeSpeaker.environment, mac)
        XCTAssertEqual(calls(machine.receive(snapshot, now: at(4))), [
            .callAccept(callId: "c7"), .meetingUtterance(callId: "c7", stream: "partial", floorVersion: 2)
        ])
        XCTAssertEqual(machine.presentationRoute?.presenter.environment, mac)
        XCTAssertTrue(calls(machine.receive(snapshot, now: at(5))).isEmpty)
    }

    func testMutingAMeetingFinishesOnePhraseBeforeTheMuteSignal() throws {
        var machine = talking()
        _ = machine.receive(.call(floorCall(2)), now: at(1))
        let capture = CallCapture(startedAt: 0)
        capture.captureStarted(inputRate: 16_000, now: 0)
        let noise = NoiseState(3)
        var stream: String?
        for index in 0..<80 {
            let frame = index < 40 ? Signal.noise(-70, noise) : Signal.tone(-20, seed: index)
            for event in capture.push(frame, rate: 16_000, guard: .none, now: Double(index) * 0.032) {
                if case .speechStart = event {
                    for case .meetingSpeech(_, let id, _) in calls(machine.speechStarted(playing: false)) { stream = id }
                }
                if case .speechFrames(let samples, let first) = event {
                    _ = machine.speechFrames(samples, first: first)
                }
            }
        }
        let sent = calls(machine.setMuted(true, ending: capture, uptime: 3))
        let id = try XCTUnwrap(stream)
        XCTAssertEqual(sent.filter { if case .callStream = $0 { return false }; return true }, [
            .meetingUtterance(callId: "c7", stream: id, floorVersion: 2),
            .callMuted(callId: "c7")
        ])
    }
}
