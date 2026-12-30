import Foundation
import XCTest
@testable import CrewKit

final class AudioCallMachineTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func at(_ seconds: TimeInterval) -> Date {
        t0.addingTimeInterval(seconds)
    }

    func call(_ id: String = "c7", agentId: String = "rvn", direction: CallDirection = .incoming, status: CallStatus = .active, transcript: [TranscriptLine] = []) -> CallView {
        CallView(id: id, agentId: agentId, direction: direction, status: status, reason: direction == .outgoing ? "Need a decision" : nil, startedAt: "2026-12-01T10:00:00.000Z", transcript: transcript)
    }

    func callMessage(_ view: CallView, id: Int = 7) -> Message {
        let lines: [JSONValue] = view.transcript.map { ["who": .string($0.who), "text": .string($0.text), "at": .string($0.at)] }
        return Message(id: id, agentId: view.agentId, role: .system, kind: .call, body: [
            "callId": .string(view.id),
            "direction": .string(view.direction.rawValue),
            "status": .string(view.status.rawValue),
            "startedAt": .string(view.startedAt),
            "transcript": .array(lines),
        ], createdAt: view.startedAt)
    }

    func sent(_ effects: [CallEffect]) -> [ClientFrame] {
        effects.compactMap { effect in
            if case .send(let frame, _) = effect { return frame }
            return nil
        }
    }

    func calls(_ effects: [CallEffect]) -> [ClientFrame] {
        sent(effects).filter { if case .callDiag = $0 { return false }; return true }
    }

    func toasts(_ effects: [CallEffect]) -> [String] {
        effects.compactMap { effect in
            if case .toast(let text) = effect { return text }
            return nil
        }
    }

    func online() -> CallMachine {
        var machine = CallMachine()
        machine.client = "ios 18.2 iPhone15,2"
        _ = machine.connection(.open)
        return machine
    }

    func linked(ringing: Bool = false) -> CallMachine {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        _ = machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(0.3))
        _ = machine.receive(.call(call()), now: at(0.3))
        _ = machine.micOpened(token: machine.micToken)
        if !ringing { _ = machine.tick(now: at(Ringback.maxSeconds)) }
        return machine
    }

    func testAnOutgoingCallStartsConnectingAndTheAckGivesTheCallId() {
        var machine = online()
        let effects = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        XCTAssertEqual(calls(effects), [.callStart(agentId: "rvn", clientId: "k1")])
        XCTAssertTrue(effects.contains(.openMic(token: 1)))
        XCTAssertTrue(sent(effects).contains(.callDiag(agentId: "rvn", callId: "", event: "browser", detail: "ios 18.2 iPhone15,2")))
        let session = try! XCTUnwrap(machine.session)
        XCTAssertEqual(CallStagePhase.of(session, phase: nil, offline: false), .connecting)
        XCTAssertEqual(CallStagePhase.subtitle(session), "Turning on the microphone…")
        _ = machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(0.2))
        XCTAssertEqual(machine.session?.callId, "c7")
        _ = machine.micOpened(token: 1)
        XCTAssertEqual(machine.session?.mic, .on)
        XCTAssertEqual(machine.session?.ringing, true)
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: machine.phase, offline: false), .connecting)
        XCTAssertEqual(machine.tick(now: at(20)), [])
        XCTAssertNotNil(machine.session)
    }

    func testWhatIsSaidBeforeTheAckIsSentRightAfterIt() {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        let wav = Wav.encode([0.1, 0.2])
        XCTAssertEqual(calls(machine.utterance(wav)), [])
        XCTAssertEqual(machine.session?.queued, 1)
        let effects = machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(1))
        XCTAssertEqual(effects, [.send(.callUtterance(callId: "c7", mime: "audio/wav"), wav)])
        XCTAssertEqual(machine.session?.queued, 0)
    }

    func testNoConnectionMeansNoCall() {
        var machine = CallMachine()
        XCTAssertEqual(machine.start(agentId: "rvn", now: t0), [.toast("No connection to the server, the call didn’t start")])
        XCTAssertNil(machine.session)
    }

    func testARefusedStartEndsTheSession() {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        let effects = machine.receive(.ack(clientId: "k1", callId: nil, error: "Unknown agent"), now: at(1))
        XCTAssertEqual(toasts(effects), ["Couldn’t start the call: Unknown agent"])
        XCTAssertTrue(effects.contains(.closeMic))
        XCTAssertNil(machine.session)
    }

    func testAStartWithoutAnAckIn15sIsAbandonedAndEndedWhenTheAckComesLate() {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        XCTAssertEqual(machine.tick(now: at(14)), [])
        let timeout = machine.tick(now: at(15))
        XCTAssertEqual(toasts(timeout), ["Couldn’t start the call"])
        XCTAssertNil(machine.session)
        XCTAssertEqual(calls(machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(16))), [.callEnd(callId: "c7")])
    }

    func testTheServerCallFrameLinksTheSessionBeforeTheAck() {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        _ = machine.receive(.call(call()), now: at(0.1))
        XCTAssertEqual(machine.session?.callId, "c7")
        XCTAssertEqual(machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(0.2)), [])
    }

    func testSpeakingOverTheAgentBargesIn() {
        var machine = linked()
        _ = machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(2))
        XCTAssertEqual(machine.speechStarted(playing: false), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        _ = machine.receive(.callPhase(callId: "c7", phase: .listening), now: at(3))
        XCTAssertEqual(machine.speechStarted(playing: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        _ = machine.toggleMute()
        XCTAssertEqual(machine.speechStarted(playing: true), [])
    }

    func testSpeechConfirmedWhileNothingPlaysSendsHearing() {
        var machine = linked()
        _ = machine.receive(.callPhase(callId: "c7", phase: .listening), now: at(2))
        XCTAssertEqual(machine.speechStarted(playing: false), [.duck(false), .send(.callHearing(callId: "c7"), nil)])
        _ = machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(3))
        XCTAssertEqual(machine.speechStarted(playing: false), [.duck(false), .send(.callHearing(callId: "c7"), nil)])
        _ = machine.toggleMute()
        XCTAssertEqual(machine.speechStarted(playing: false), [])
    }

    func testNoHearingOrBargeInBeforeTheCallIsLinked() {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        XCTAssertEqual(machine.speechStarted(playing: false), [])
        XCTAssertEqual(machine.speechStarted(playing: true), [])
        XCTAssertEqual(machine.speechMaybe(playing: true), [])
    }

    func testTheFirstSpeechFrameDucksTheAgentAndABlipBringsItBack() {
        var machine = linked()
        XCTAssertEqual(machine.speechMaybe(playing: true), [.duck(true)])
        XCTAssertEqual(machine.speechMaybe(playing: false), [])
        XCTAssertEqual(machine.speechGone(), [.duck(false)])
        XCTAssertEqual(machine.speechMaybe(playing: true), [.duck(true)])
        XCTAssertEqual(machine.speechStarted(playing: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        _ = machine.toggleMute()
        XCTAssertEqual(machine.speechMaybe(playing: true), [])
    }

    func reply(_ seq: Int) -> CallAudioHeader {
        CallAudioHeader(callId: "c7", seq: seq, mime: "audio/wav", kind: "reply")
    }

    func testAgentAudioThatArrivesWhileHeSpeaksIsStoppedWithOneBargeIn() {
        var machine = linked()
        _ = machine.receive(.callPhase(callId: "c7", phase: .listening), now: at(2))
        XCTAssertEqual(machine.speechStarted(playing: false), [.duck(false), .send(.callHearing(callId: "c7"), nil)])
        XCTAssertEqual(machine.audio(reply(1), Data([1]), userSpeaking: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        XCTAssertEqual(machine.session?.speaking, false)
        XCTAssertEqual(machine.audio(reply(2), Data([2]), userSpeaking: true), [])
        XCTAssertEqual(machine.audio(reply(3), Data([3]), userSpeaking: true), [])
        XCTAssertEqual(machine.session?.speaking, false)
    }

    func testABargeInAtTheStartOfHisSpeechAlsoDropsTheChunksStillOnTheWay() {
        var machine = linked()
        XCTAssertEqual(machine.audio(reply(1), Data([1])), [.play(reply(1), Data([1]), greeting: false)])
        XCTAssertEqual(machine.session?.speaking, true)
        XCTAssertEqual(machine.speechStarted(playing: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        XCTAssertEqual(machine.audio(reply(2), Data([2]), userSpeaking: true), [])
        XCTAssertEqual(machine.session?.speaking, false)
    }

    func testAfterHisPhraseTheAgentsAudioPlaysAgain() {
        var machine = linked()
        _ = machine.speechStarted(playing: false)
        XCTAssertEqual(machine.audio(reply(1), Data([1]), userSpeaking: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        XCTAssertEqual(calls(machine.utterance(Wav.encode([0.5]))), [.callUtterance(callId: "c7", mime: Wav.mime)])
        XCTAssertEqual(machine.audio(reply(2), Data([2])), [.play(reply(2), Data([2]), greeting: false)])
        XCTAssertEqual(machine.session?.speaking, true)
        XCTAssertEqual(machine.audio(reply(3), Data([3]), userSpeaking: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        _ = machine.speechGone()
        XCTAssertEqual(machine.audio(reply(4), Data([4]), userSpeaking: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
    }

    func testWhileMutedHisSpeechDoesNotStopTheAgent() {
        var machine = linked()
        _ = machine.toggleMute()
        XCTAssertEqual(machine.audio(reply(1), Data([1]), userSpeaking: true), [.play(reply(1), Data([1]), greeting: false)])
        XCTAssertEqual(machine.session?.speaking, true)
        _ = machine.toggleMute()
        XCTAssertEqual(machine.audio(reply(2), Data([2]), userSpeaking: true), [.stopPlayback, .send(.callBargeIn(callId: "c7"), nil)])
        XCTAssertEqual(machine.session?.speaking, false)
    }

    func testCallingAnAgentRingsButAnsweringOrRejoiningDoesNot() {
        var machine = online()
        let effects = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        let ring = effects.firstIndex(of: .startRingback)
        let mic = effects.firstIndex(of: .openMic(token: 1))
        XCTAssertNotNil(ring)
        XCTAssertNotNil(mic)
        XCTAssertLessThan(ring ?? 99, mic ?? 0)
        XCTAssertEqual(machine.session?.ringing, true)
        let hungUp = machine.hangUp(now: at(1))
        XCTAssertTrue(hungUp.contains(.stopRingback))
        XCTAssertFalse(hungUp.contains(.startRingback))
        let incoming = call("c9", agentId: "hb", direction: .outgoing, status: .ringing)
        XCTAssertFalse(machine.accept(incoming, now: at(2)).contains(.startRingback))
        XCTAssertEqual(machine.session?.ringing, false)
        XCTAssertFalse(machine.hangUp(now: at(3)).contains(.stopRingback))
        XCTAssertFalse(machine.rejoin(call("c7"), now: at(4)).contains(.startRingback))
        XCTAssertEqual(machine.session?.ringing, false)
        var offline = CallMachine()
        XCTAssertFalse(offline.start(agentId: "rvn", now: t0).contains(.startRingback))
    }

    func testItRingsUntilTheFirstAudioFrameAndShowsConnectingMeanwhile() {
        var machine = linked(ringing: true)
        XCTAssertEqual(machine.session?.callId, "c7")
        XCTAssertEqual(machine.session?.mic, .on)
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: .listening, offline: false), .connecting)
        XCTAssertEqual(machine.speechStarted(playing: false), [.duck(false), .send(.callHearing(callId: "c7"), nil)])
        XCTAssertEqual(calls(machine.utterance(Wav.encode([0.5]))), [.callUtterance(callId: "c7", mime: Wav.mime)])
        XCTAssertEqual(machine.audio(CallAudioHeader(callId: "other", seq: 0, mime: "audio/wav"), Data([9])), [])
        XCTAssertEqual(machine.session?.ringing, true)
        let greeting = CallAudioHeader(callId: "c7", seq: 0, mime: "audio/wav", kind: "greeting")
        XCTAssertEqual(machine.audio(greeting, Data([1])), [.pickUp, .play(greeting, Data([1]), greeting: true)])
        XCTAssertEqual(machine.session?.ringing, false)
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: .listening, offline: false), .speaking)
        let next = CallAudioHeader(callId: "c7", seq: 1, mime: "audio/wav", kind: "greeting")
        XCTAssertEqual(machine.audio(next, Data([2])), [.play(next, Data([2]), greeting: true)])
        XCTAssertFalse(machine.hangUp(now: at(5)).contains(.stopRingback))
    }

    func testTheSpeakingPhaseOrAnAgentPlacedCallPicksUp() {
        var machine = linked(ringing: true)
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(3)), [])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(4)), [.pickUp])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(5)), [])
        var early = online()
        _ = early.start(agentId: "rvn", clientId: "k1", now: t0)
        XCTAssertEqual(early.receive(.callPhase(callId: "c7", phase: .speaking), now: at(1)), [])
        XCTAssertEqual(early.session?.ringing, true)
        XCTAssertEqual(early.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(1.1)), [.pickUp])
        var placed = linked(ringing: true)
        XCTAssertEqual(placed.receive(.call(call(direction: .outgoing)), now: at(2)), [.pickUp])
        XCTAssertEqual(placed.session?.ringing, false)
    }

    func testTheRingbackStopsWaitingAfter150s() {
        var machine = linked(ringing: true)
        XCTAssertEqual(machine.tick(now: at(149)), [])
        XCTAssertEqual(machine.session?.ringing, true)
        XCTAssertEqual(machine.tick(now: at(150)), [.pickUp])
        XCTAssertEqual(machine.session?.ringing, false)
        XCTAssertEqual(machine.tick(now: at(151)), [])
    }

    func testACallThatEndsWhileItRingsStopsTheRingback() {
        var machine = linked(ringing: true)
        let ended = machine.receive(.call(call(status: .ended)), now: at(10))
        XCTAssertTrue(ended.contains(.stopRingback))
        XCTAssertTrue(ended.contains(.endTone))
        XCTAssertNil(machine.session)
        XCTAssertEqual(machine.tick(now: at(150)), [])
        var timedOut = online()
        _ = timedOut.start(agentId: "rvn", clientId: "k1", now: t0)
        XCTAssertTrue(timedOut.tick(now: at(15)).contains(.stopRingback))
    }

    func testTheStageShowsConnectingWhileItRingsEvenWithAMicrophoneProblem() {
        var session = CallSession(agentId: "rvn", callId: "c7", since: t0)
        session.ringing = true
        session.mic = .error
        XCTAssertEqual(CallStagePhase.of(session, phase: .speaking, offline: false), .connecting)
        XCTAssertEqual(CallStagePhase.of(session, phase: nil, offline: true), .offline)
        session.ringing = false
        XCTAssertEqual(CallStagePhase.of(session, phase: .speaking, offline: false), .noMicrophone)
    }

    func testAgentAudioPlaysAndTheGreetingIsMarked() {
        var machine = linked()
        let untagged = CallAudioHeader(callId: "c7", seq: 0, mime: "audio/mpeg")
        XCTAssertEqual(machine.audio(untagged, Data([1])), [.play(untagged, Data([1]), greeting: true)])
        XCTAssertEqual(machine.session?.speaking, true)
        _ = machine.playbackIdle()
        XCTAssertEqual(machine.session?.speaking, false)
        let after = CallAudioHeader(callId: "c7", seq: 1, mime: "audio/wav")
        XCTAssertEqual(machine.audio(after, Data([2])), [.play(after, Data([2]), greeting: false)])
        let tagged = CallAudioHeader(callId: "c7", seq: 2, mime: "audio/mpeg", kind: "greeting")
        XCTAssertEqual(machine.audio(tagged, Data([3])), [.play(tagged, Data([3]), greeting: true)])
        let reply = CallAudioHeader(callId: "c7", seq: 3, mime: "audio/wav", kind: "reply")
        XCTAssertEqual(machine.audio(reply, Data([3])), [.play(reply, Data([3]), greeting: false)])
        XCTAssertEqual(machine.audio(CallAudioHeader(callId: "other", seq: 4, mime: "audio/wav"), Data([4])), [])
        XCTAssertEqual(machine.stopAudio(callId: "c7"), [.stopPlayback])
        XCTAssertEqual(machine.session?.speaking, false)
        let filler = CallAudioHeader(callId: "c7", seq: 5, mime: "audio/mpeg", kind: "filler")
        _ = machine.audio(filler, Data([5]))
        XCTAssertEqual(machine.session?.speaking, false)
    }

    func testAnAgentLineWithoutAudioIsMarkedNotHeard() {
        var machine = linked()
        let header = CallAudioHeader(callId: "c7", seq: 1, mime: "audio/wav", kind: "reply")
        _ = machine.audio(header, Data([1]))
        let heard = [TranscriptLine(who: "andrei", text: "Hi", at: ""), TranscriptLine(who: "agent", text: "Hello", at: "")]
        _ = machine.receive(.call(call(transcript: heard)), now: at(3))
        XCTAssertEqual(machine.session?.unspoken, [])
        let silent = heard + [TranscriptLine(who: "agent", text: "(details in chat)", at: "")]
        _ = machine.receive(.call(call(transcript: silent)), now: at(4))
        XCTAssertEqual(machine.session?.unspoken, [2])
    }

    func testMovedToAnotherDeviceReleasesTheMicrophone() {
        var machine = linked()
        let effects = machine.moved(callId: "c7")
        XCTAssertTrue(effects.contains(.closeMic))
        XCTAssertEqual(toasts(effects), ["The call continues on another device"])
        XCTAssertEqual(calls(effects), [])
        XCTAssertNil(machine.session)
    }

    func testTheAgentEndingTheCallClosesItWithTheEndTone() {
        var machine = linked()
        let effects = machine.receive(.call(call(status: .ended)), now: at(30))
        XCTAssertTrue(effects.contains(.endTone))
        XCTAssertTrue(effects.contains(.closeMic))
        XCTAssertEqual(toasts(effects), ["Call ended"])
        XCTAssertNil(machine.session)
    }

    func testTheAgentHangingUpAfterItsGoodbyeClosesTheCallCleanly() {
        var machine = linked()
        let goodbye = CallAudioHeader(callId: "c7", seq: 4, mime: "audio/wav", kind: "reply")
        _ = machine.audio(goodbye, Data([1]))
        XCTAssertEqual(machine.session?.speaking, true)
        XCTAssertEqual(machine.receive(.callStopAudio(callId: "c7"), now: at(20)), [.stopPlayback])
        XCTAssertEqual(machine.session?.speaking, false)
        let ended = machine.receive(.message(callMessage(call(status: .ended))), now: at(20.1))
        XCTAssertEqual(calls(ended), [])
        XCTAssertTrue(ended.contains(.closeMic))
        XCTAssertTrue(ended.contains(.stopPlayback))
        XCTAssertTrue(ended.contains(.endTone))
        XCTAssertEqual(toasts(ended), ["Call ended"])
        XCTAssertNil(machine.session)
        XCTAssertEqual(machine.receive(.call(call(status: .ended)), now: at(20.2)), [])
        XCTAssertEqual(machine.audio(CallAudioHeader(callId: "c7", seq: 5, mime: "audio/wav"), Data([2])), [])
        XCTAssertEqual(machine.speechStarted(playing: false), [])
        XCTAssertNil(machine.liveCall(agentId: "rvn"))
    }

    func testHangingUpOfflineSendsWhatWasSaidAsAVoiceMessageAndTheEndAfterReconnect() throws {
        var machine = linked()
        _ = machine.connection(.offline)
        let one = Wav.encode([Float](repeating: 0.2, count: 160))
        let two = Wav.encode([Float](repeating: 0.3, count: 160))
        XCTAssertEqual(calls(machine.utterance(one)), [])
        _ = machine.utterance(two)
        XCTAssertEqual(machine.session?.queued, 2)
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: nil, offline: true), .offline)
        let effects = machine.hangUp(now: at(40))
        XCTAssertEqual(calls(effects), [])
        let voice = effects.compactMap { effect -> Data? in
            if case .sendVoice("rvn", "audio/wav", let data) = effect { return data }
            return nil
        }
        XCTAssertEqual(try XCTUnwrap(Wav.decode(try XCTUnwrap(voice.first))).samples.count, 160 + 6400 + 160)
        XCTAssertEqual(toasts(effects), ["What you said offline will be sent as a message"])
        _ = machine.connection(.open)
        let reconnect = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())]]), now: at(45))
        XCTAssertEqual(calls(reconnect), [.callEnd(callId: "c7")])
        XCTAssertEqual(calls(machine.hangUp(now: at(46))), [])
    }

    func frame(_ value: Float = 0.25) -> [Float] {
        [Float](repeating: value, count: SpeechAudio.frameSamples)
    }

    func testSpeechIsStreamedInChunksOfAtLeast100msUnderOneIdThatTheUtteranceNames() {
        var machine = linked()
        XCTAssertEqual(CallMachine.streamChunkSamples, 1600)
        XCTAssertEqual(machine.speechFrames(frame() + frame(), first: true, streamId: "s1"), [])
        XCTAssertEqual(machine.speechFrames(frame(0.5), first: false), [])
        let chunk: [Float] = frame() + frame() + frame(0.5) + frame(-0.5)
        XCTAssertEqual(machine.speechFrames(frame(-0.5), first: false), [.send(.callStream(callId: "c7", stream: "s1"), Wav.pcm16(chunk))])
        XCTAssertEqual(machine.speechFrames(frame(0.1), first: false), [])
        let wav = Wav.encode([0.3])
        XCTAssertEqual(machine.utterance(wav), [
            .send(.callStream(callId: "c7", stream: "s1"), Wav.pcm16(frame(0.1))),
            .send(.callUtterance(callId: "c7", mime: Wav.mime, stream: "s1"), wav),
        ])
        XCTAssertEqual(machine.utterance(wav), [.send(.callUtterance(callId: "c7", mime: Wav.mime), wav)])
        XCTAssertEqual(machine.speechFrames(frame(), first: false), [])
        _ = machine.speechFrames(frame(), first: true, streamId: "s2")
        let sound = PhraseSound(level: -30, usual: -20, background: -45, voices: 0.3, voiced: true)
        XCTAssertEqual(calls(machine.utterance(wav, sound: sound)), [.callStream(callId: "c7", stream: "s2"), .callUtterance(callId: "c7", mime: Wav.mime, stream: "s2", sound: sound)])
    }

    func testNothingIsStreamedWhileMutedBeforeTheCallHasAnIdOrOffline() {
        var muted = linked()
        _ = muted.toggleMute()
        XCTAssertEqual(muted.speechFrames(frame() + frame() + frame() + frame(), first: true, streamId: "s1"), [])
        var early = online()
        _ = early.start(agentId: "rvn", clientId: "k1", now: t0)
        XCTAssertEqual(early.speechFrames(frame() + frame() + frame() + frame(), first: true, streamId: "s1"), [])
        let wav = Wav.encode([0.3])
        _ = early.utterance(wav)
        XCTAssertEqual(calls(early.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(1))), [.callUtterance(callId: "c7", mime: Wav.mime)])
        var offline = linked()
        _ = offline.connection(.connecting)
        XCTAssertEqual(offline.speechFrames(frame() + frame() + frame() + frame(), first: true, streamId: "s1"), [])
        _ = offline.connection(.open)
        XCTAssertEqual(offline.speechFrames(frame() + frame() + frame() + frame(), first: false), [])
    }

    func testMutingInTheMiddleOfAPhraseDropsItsStream() {
        var machine = linked()
        _ = machine.speechFrames(frame(), first: true, streamId: "s1")
        _ = machine.toggleMute()
        _ = machine.toggleMute()
        XCTAssertEqual(machine.speechFrames(frame() + frame() + frame() + frame(), first: false), [])
        let wav = Wav.encode([0.3])
        XCTAssertEqual(calls(machine.utterance(wav)), [.callUtterance(callId: "c7", mime: Wav.mime)])
    }

    func testAStreamThatCouldNotBeSentIsAbandonedButAnOfflinePhraseKeepsItsId() {
        var lost = linked()
        _ = lost.speechFrames(frame(), first: true, streamId: "s1")
        _ = lost.connection(.connecting)
        XCTAssertEqual(lost.speechFrames(frame() + frame() + frame(), first: false), [])
        let wav = Wav.encode([0.3])
        _ = lost.utterance(wav)
        _ = lost.connection(.open)
        XCTAssertEqual(calls(lost.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())]]), now: at(50))), [.callAccept(callId: "c7"), .callUtterance(callId: "c7", mime: Wav.mime)])
        var kept = linked()
        let chunk: [Float] = frame() + frame() + frame() + frame()
        XCTAssertEqual(calls(kept.speechFrames(chunk, first: true, streamId: "s2")), [.callStream(callId: "c7", stream: "s2")])
        _ = kept.connection(.connecting)
        XCTAssertEqual(kept.utterance(wav), [])
        XCTAssertEqual(kept.session?.queued, 1)
        _ = kept.connection(.open)
        XCTAssertEqual(calls(kept.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())]]), now: at(50))), [.callAccept(callId: "c7"), .callUtterance(callId: "c7", mime: Wav.mime, stream: "s2")])
    }

    func testAReconnectRejoinsTheCallAndFlushesQueuedPhrases() {
        var machine = linked()
        _ = machine.connection(.connecting)
        let wav = Wav.encode([0.4])
        _ = machine.utterance(wav)
        _ = machine.connection(.open)
        let effects = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())]]), now: at(50))
        XCTAssertEqual(calls(effects), [.callAccept(callId: "c7"), .callUtterance(callId: "c7", mime: "audio/wav")])
        XCTAssertNotNil(machine.session)
        let ended = machine.receive(.call(call(status: .ended)), now: at(55))
        XCTAssertEqual(toasts(ended), ["The call dropped"])
    }

    func testASnapshotMidSessionKeepsTheCallAsItIs() {
        var machine = linked()
        _ = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())]]), now: at(40))
        _ = machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(41))
        XCTAssertEqual(machine.phase, .speaking)
        let refresh = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())], "sparrow": []]), now: at(42))
        XCTAssertEqual(calls(refresh), [])
        XCTAssertEqual(toasts(refresh), [])
        XCTAssertEqual(machine.phase, .speaking)
        XCTAssertEqual(machine.session?.callId, "c7")
        _ = machine.connection(.connecting)
        _ = machine.connection(.open)
        let rejoin = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())]]), now: at(50))
        XCTAssertEqual(calls(rejoin), [.callAccept(callId: "c7")])
        XCTAssertNil(machine.phase)
        _ = machine.receive(.callPhase(callId: "c7", phase: .listening), now: at(51))
        let gone = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call(status: .ended))]]), now: at(52))
        XCTAssertEqual(toasts(gone), ["The call dropped"])
        XCTAssertNil(machine.session)
    }

    func testAReconnectAfterTheCallWasClosedReportsTheDrop() {
        var machine = linked()
        _ = machine.connection(.offline)
        _ = machine.connection(.open)
        let effects = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call(status: .ended))]]), now: at(60))
        XCTAssertEqual(toasts(effects), ["The call dropped"])
        XCTAssertNil(machine.session)
    }

    func testAMicrophoneProblemShowsAndATryAgainReopensIt() {
        var machine = linked()
        let token = machine.micToken
        _ = machine.micFailed(token: token, problem: .denied)
        XCTAssertEqual(machine.session?.mic, .error)
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: .listening, offline: false), .noMicrophone)
        XCTAssertEqual(machine.session?.micProblem?.title, "No microphone access")
        XCTAssertEqual(MicProblem.denied.body(agentName: "RVN"), "Turn it on in Settings → Crew → Microphone")
        let retry = machine.retryMic()
        XCTAssertTrue(retry.contains(.openMic(token: token + 1)))
        XCTAssertEqual(machine.session?.mic, .starting)
        XCTAssertEqual(machine.micOpened(token: token), [.closeMic])
        XCTAssertEqual(machine.session?.mic, .starting)
        _ = machine.micStalled(token: token + 1, note: "Waiting")
        XCTAssertEqual(machine.session?.micNote, "Waiting")
        _ = machine.micOpened(token: token + 1)
        XCTAssertEqual(machine.session?.mic, .on)
    }

    func testMuteStopsSendingAndShowsMuted() {
        var machine = linked()
        XCTAssertEqual(machine.toggleMute(), [.send(.callMuted(callId: "c7"), nil), .setMuted(true), .duck(false)])
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: .listening, offline: false), .muted)
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: .thinking, offline: false), .thinking)
        XCTAssertEqual(CallStagePhase.subtitle(machine.session!), "Your microphone is off")
        XCTAssertEqual(machine.utterance(Wav.encode([0.5])), [])
        XCTAssertEqual(machine.toggleMute(), [.setMuted(false)])
    }

    func testAnIncomingRingIsListedAcceptedAndDeclined() {
        var machine = online()
        let ring = call("c9", agentId: "hb", direction: .outgoing, status: .ringing)
        _ = machine.receive(.message(callMessage(ring, id: 9)), now: t0)
        XCTAssertEqual(machine.ringing.map(\.id), ["c9"])
        XCTAssertEqual(machine.decline(ring), [.send(.callDecline(callId: "c9"), nil)])
        let accepted = machine.accept(ring, now: at(1))
        XCTAssertEqual(calls(accepted), [.callAccept(callId: "c9")])
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.session?.agentId, "hb")
        XCTAssertEqual(machine.accept(ring, now: at(2)), [])
        _ = machine.receive(.call(call("c9", agentId: "hb", direction: .outgoing, status: .active)), now: at(2))
        XCTAssertTrue(machine.ringing.isEmpty)
        XCTAssertEqual(machine.liveCall(agentId: "hb")?.id, "c9")
    }

    func ring(_ status: CallStatus = .ringing) -> CallView {
        call("c9", agentId: "hb", direction: .outgoing, status: status)
    }

    func testAnAnswerFromTheLockScreenWaitsForTheSocketThenAcceptsTheRingOnce() {
        var machine = CallMachine()
        let answered = machine.answer(callId: "c9", agentId: "hb", now: t0)
        XCTAssertEqual(calls(answered), [])
        XCTAssertTrue(answered.contains(.openMic(token: 1)))
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.session?.agentId, "hb")
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: nil, offline: false), .connecting)
        _ = machine.connection(.open)
        let synced = machine.receive(.snapshot(agents: [], messages: ["hb": [callMessage(ring(), id: 9)]]), now: at(2))
        XCTAssertEqual(calls(synced), [.callAccept(callId: "c9")])
        XCTAssertEqual(toasts(synced), [])
        XCTAssertEqual(machine.session?.ringing, false)
        let active = machine.receive(.call(ring(.active)), now: at(3))
        XCTAssertEqual(calls(active), [])
        XCTAssertEqual(machine.session?.callId, "c9")
        XCTAssertEqual(machine.answer(callId: "c9", agentId: "hb", now: at(4)), [])
        XCTAssertNil(machine.tick(now: at(60)).first { if case .toast = $0 { return true }; return false })
        XCTAssertNotNil(machine.session)
    }

    func testWhatHeSaysBeforeTheAnsweredCallIsAcceptedGoesOutRightAfterTheAccept() {
        var machine = CallMachine()
        _ = machine.answer(callId: "c9", agentId: "hb", now: t0)
        _ = machine.micOpened(token: machine.micToken)
        let wav = Wav.encode([0.3])
        XCTAssertEqual(calls(machine.utterance(wav, now: at(1))), [])
        _ = machine.connection(.open)
        XCTAssertEqual(calls(machine.speechStarted(playing: false, now: at(1.5))), [])
        XCTAssertEqual(calls(machine.speechFrames([0.1, 0.2], first: true)), [])
        XCTAssertEqual(calls(machine.utterance(wav, now: at(2))), [])
        XCTAssertEqual(machine.session?.queued, 2)
        let synced = machine.receive(.snapshot(agents: [], messages: ["hb": [callMessage(ring(), id: 9)]]), now: at(3))
        XCTAssertEqual(calls(synced), [.callAccept(callId: "c9"), .callUtterance(callId: "c9", mime: Wav.mime), .callUtterance(callId: "c9", mime: Wav.mime)])
        XCTAssertEqual(machine.session?.queued, 0)
    }

    func testAnAnswerForACallTakenElsewhereOrAlreadyOverAcceptsNothing() {
        var elsewhere = CallMachine()
        _ = elsewhere.answer(callId: "c9", agentId: "hb", now: t0)
        _ = elsewhere.connection(.open)
        let moved = elsewhere.receive(.snapshot(agents: [], messages: ["hb": [callMessage(ring(.active), id: 9)]]), now: at(2))
        XCTAssertEqual(calls(moved), [])
        XCTAssertEqual(toasts(moved), ["The call continues on another device"])
        XCTAssertNil(elsewhere.session)

        var late = CallMachine()
        _ = late.answer(callId: "c9", agentId: "hb", now: t0)
        _ = late.connection(.open)
        let missed = late.receive(.snapshot(agents: [], messages: ["hb": [callMessage(ring(.missed), id: 9)]]), now: at(2))
        XCTAssertEqual(calls(missed), [])
        XCTAssertEqual(toasts(missed), ["The call already ended"])
        XCTAssertNil(late.session)

        var open = online()
        _ = open.receive(.snapshot(agents: [], messages: ["hb": [callMessage(ring(.declined), id: 9)]]), now: t0)
        let over = open.answer(callId: "c9", agentId: "hb", now: at(1))
        XCTAssertEqual(calls(over), [])
        XCTAssertEqual(toasts(over), ["The call already ended"])
        XCTAssertNil(open.session)
    }

    func testAnAnswerOnAnOpenSocketAcceptsAKnownRingAtOnceOrWhenItsFrameArrives() {
        var known = online()
        _ = known.receive(.snapshot(agents: [], messages: ["hb": [callMessage(ring(), id: 9)]]), now: t0)
        XCTAssertEqual(calls(known.answer(callId: "c9", agentId: "hb", now: at(1))), [.callAccept(callId: "c9")])
        XCTAssertEqual(known.session?.callId, "c9")

        var early = online()
        _ = early.receive(.snapshot(agents: [], messages: [:]), now: t0)
        XCTAssertEqual(calls(early.answer(callId: "c9", agentId: "hb", now: at(1))), [])
        XCTAssertEqual(calls(early.receive(.message(callMessage(ring(), id: 9)), now: at(1.5))), [.callAccept(callId: "c9")])
        XCTAssertEqual(early.session?.callId, "c9")
    }

    func testAnAnswerThatNeverReachesTheServerGivesUp() {
        var machine = CallMachine()
        _ = machine.answer(callId: "c9", agentId: "hb", now: t0)
        _ = machine.tick(now: at(CallMachine.answerTimeout - 1))
        XCTAssertNotNil(machine.session)
        let gaveUp = machine.tick(now: at(CallMachine.answerTimeout))
        XCTAssertEqual(toasts(gaveUp), ["Couldn’t reach the call"])
        XCTAssertTrue(gaveUp.contains(.closeMic))
        XCTAssertNil(machine.session)
    }

    func testAnAnswerDuringAnotherCallHangsThatOneUpFirst() {
        var machine = linked()
        _ = machine.receive(.snapshot(agents: [], messages: ["rvn": [callMessage(call())], "hb": [callMessage(ring(), id: 9)]]), now: at(5))
        let effects = machine.answer(callId: "c9", agentId: "hb", now: at(6))
        XCTAssertEqual(calls(effects), [.callEnd(callId: "c7"), .callAccept(callId: "c9")])
        XCTAssertEqual(machine.session?.callId, "c9")
    }

    func testADeclineBeforeTheSocketConnectsGoesOutWithTheFirstSnapshot() {
        var machine = CallMachine()
        XCTAssertEqual(machine.decline(callId: "c9"), [])
        XCTAssertTrue(machine.hasPendingDeclines)
        _ = machine.connection(.open)
        let synced = machine.receive(.snapshot(agents: [], messages: ["hb": [callMessage(ring(), id: 9)]]), now: t0)
        XCTAssertEqual(calls(synced), [.callDecline(callId: "c9")])
        XCTAssertFalse(machine.hasPendingDeclines)
        XCTAssertEqual(calls(machine.receive(.snapshot(agents: [], messages: [:]), now: at(1))), [])
        XCTAssertEqual(machine.decline(callId: "c9"), [.send(.callDecline(callId: "c9"), nil)])
    }

    func testAnAnswerCancelsADeclineStillWaiting() {
        var machine = CallMachine()
        _ = machine.decline(callId: "c9")
        _ = machine.answer(callId: "c9", agentId: "hb", now: t0)
        XCTAssertFalse(machine.hasPendingDeclines)
    }

    func testMutingInTheMiddleOfAPhraseSendsWhatWasSaid() throws {
        for (speech, sent) in [(40, true), (3, false), (0, false)] {
            var machine = linked()
            let capture = CallCapture(startedAt: 0)
            capture.captureStarted(inputRate: 16000, now: 0)
            let noise = NoiseState(3)
            var stream: String?
            var streamed = 0
            for index in 0..<(40 + speech) {
                let frame = index < 40 ? Signal.noise(-70, noise) : Signal.tone(-20, seed: index)
                for event in capture.push(frame, rate: 16000, guard: .none, now: Double(index) * 0.032) {
                    var effects: [CallEffect] = []
                    if case .speechStart = event { effects = machine.speechStarted(playing: false) }
                    if case .speechFrames(let samples, let first) = event { effects = machine.speechFrames(samples, first: first, streamId: "s1") }
                    for case .send(.callStream(_, let id, nil), let pcm) in effects {
                        stream = id
                        streamed += pcm?.count ?? 0
                    }
                }
            }
            var effects = machine.setMuted(true, ending: capture, uptime: 3)
            XCTAssertEqual(Array(effects.suffix(3)), [.send(.callMuted(callId: "c7"), nil), .setMuted(true), .duck(false)])
            effects.removeLast(3)
            let phrases = effects.compactMap { effect -> (stream: String?, wav: Data?)? in
                if case .send(.callUtterance(_, _, let stream, _), let wav) = effect { return (stream, wav) }
                return nil
            }
            XCTAssertEqual(phrases.count, sent ? 1 : 0)
            for case .send(.callStream(_, _, nil), let pcm) in effects { streamed += pcm?.count ?? 0 }
            if let phrase = phrases.first {
                XCTAssertEqual(phrase.stream, stream)
                let audio = try XCTUnwrap(phrase.wav.flatMap(Wav.decode))
                XCTAssertGreaterThan(audio.duration, 1.2)
                XCTAssertEqual(streamed, audio.samples.count * 2)
            }
            capture.setMuted(true)
            XCTAssertEqual(capture.finish(now: 4), [])
            XCTAssertEqual(machine.setMuted(false, ending: capture), [.setMuted(false)])
        }
    }

    func testSetMutedChangesOnlyWhatDiffers() {
        var machine = linked()
        XCTAssertEqual(machine.setMuted(false), [])
        XCTAssertEqual(machine.setMuted(true), [.send(.callMuted(callId: "c7"), nil), .setMuted(true), .duck(false)])
        XCTAssertEqual(machine.setMuted(true), [])
        XCTAssertEqual(machine.session?.muted, true)
        var idle = CallMachine()
        XCTAssertEqual(idle.setMuted(true), [])
    }

    func cues(_ effects: [CallEffect]) -> [ThinkingCue] {
        effects.compactMap { effect in
            if case .playCue(let cue) = effect { return cue }
            return nil
        }
    }

    func testHisPhraseTakenAndTheCallTurningToThinkingPlaysTheAcceptCueOnce() {
        var machine = linked()
        _ = machine.receive(.callPhase(callId: "c7", phase: .listening), now: at(200))
        let wav = Wav.encode([0.1, 0.2])
        XCTAssertEqual(calls(machine.utterance(wav, now: at(201))), [.callUtterance(callId: "c7", mime: "audio/wav")])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(201.4)), [.playCue(.accept)])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(201.5)), [])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(204)), [])
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(206)), [])
        _ = machine.receive(.callPhase(callId: "c7", phase: .listening), now: at(207))
        _ = machine.utterance(wav, now: at(208))
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(208 + ThinkingCues.acceptWindow + 0.5)), [])
    }

    func testAPhraseSentAtTheAckCountsForTheAcceptCue() {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        _ = machine.utterance(Wav.encode([0.1]), now: at(0.5))
        _ = machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(1))
        _ = machine.receive(.call(call()), now: at(1))
        _ = machine.tick(now: at(Ringback.maxSeconds))
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(Ringback.maxSeconds + 1)), [])
        var quick = online()
        _ = quick.start(agentId: "rvn", clientId: "k1", now: t0)
        _ = quick.utterance(Wav.encode([0.1]), now: at(0.5))
        _ = quick.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(1))
        _ = quick.receive(.call(call()), now: at(1))
        _ = quick.audio(reply(0), Data([1]), now: at(1.5))
        XCTAssertEqual(quick.session?.ringing, false)
        XCTAssertEqual(quick.receive(.callPhase(callId: "c7", phase: .thinking), now: at(3)), [.playCue(.accept)])
    }

    func testAQuietTickEvery2sFrom3sWhileTheAgentKeepsThinking() {
        var machine = linked()
        _ = machine.utterance(Wav.encode([0.1]), now: at(200))
        XCTAssertEqual(cues(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(200.5))), [.accept])
        XCTAssertEqual(machine.tick(now: at(203.4)), [])
        XCTAssertEqual(machine.tick(now: at(203.6)), [.playCue(.tick)])
        XCTAssertEqual(machine.tick(now: at(205.5)), [])
        XCTAssertEqual(machine.tick(now: at(205.7)), [.playCue(.tick)])
        _ = machine.receive(.callPhase(callId: "c7", phase: .speaking), now: at(206))
        XCTAssertEqual(machine.tick(now: at(230)), [])
        _ = machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(231))
        XCTAssertEqual(machine.tick(now: at(234.1)), [.playCue(.tick)])
        _ = machine.hangUp(now: at(235))
        XCTAssertEqual(machine.tick(now: at(240)), [])
    }

    func testNoCueOverTheAgentsVoiceHisSpeechOrTheRingback() {
        var machine = linked(ringing: true)
        XCTAssertEqual(machine.session?.ringing, true)
        _ = machine.utterance(Wav.encode([0.1]), now: at(1))
        XCTAssertEqual(machine.receive(.callPhase(callId: "c7", phase: .thinking), now: at(1.3)), [])
        XCTAssertEqual(cues(machine.tick(now: at(5))), [])
        XCTAssertEqual(cues(machine.tick(now: at(9))), [])
        XCTAssertEqual(cues(machine.audio(reply(0), Data([1]), now: at(10))), [])
        XCTAssertEqual(machine.session?.ringing, false)
        XCTAssertEqual(machine.tick(now: at(12.9)), [])
        XCTAssertEqual(machine.tick(now: at(13.1)), [.playCue(.tick)])
        XCTAssertEqual(machine.tick(now: at(16), playing: true), [])
        XCTAssertEqual(machine.tick(now: at(18.9)), [])
        XCTAssertEqual(machine.tick(now: at(19.1)), [.playCue(.tick)])
        XCTAssertEqual(machine.tick(now: at(22), userSpeaking: true), [])
        XCTAssertEqual(machine.tick(now: at(24.9)), [])
        XCTAssertEqual(machine.tick(now: at(25.1)), [.playCue(.tick)])
        _ = machine.speechMaybe(playing: false, now: at(26))
        XCTAssertEqual(machine.tick(now: at(28.9)), [])
        _ = machine.speechStarted(playing: false, now: at(28.9))
        XCTAssertEqual(machine.tick(now: at(31.8)), [])
        XCTAssertEqual(machine.tick(now: at(32)), [.playCue(.tick)])
        _ = machine.audio(reply(1), Data([1]), now: at(33))
        XCTAssertEqual(cues(machine.tick(now: at(35.9))), [])
    }

    func testTheCallDiagFrame() throws {
        let frame = ClientFrame.callDiag(agentId: "rvn", callId: "c7", event: "first-frame", detail: "ms=120")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(frame.encoded().utf8)) as? [String: String])
        XCTAssertEqual(object, ["t": "call.diag", "agentId": "rvn", "callId": "c7", "event": "first-frame", "detail": "ms=120"])
    }
}
