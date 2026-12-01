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

    func linked() -> CallMachine {
        var machine = online()
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        _ = machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(0.3))
        _ = machine.receive(.call(call()), now: at(0.3))
        _ = machine.micOpened(token: machine.micToken)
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
        XCTAssertEqual(CallStagePhase.of(machine.session!, phase: machine.phase, offline: false), .listening)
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

    func testCallingAnAgentPlaysTheIntroButAnsweringOrRejoiningDoesNot() {
        var machine = online()
        let effects = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        let intro = effects.firstIndex(of: .playIntro)
        let mic = effects.firstIndex(of: .openMic(token: 1))
        XCTAssertNotNil(intro)
        XCTAssertNotNil(mic)
        XCTAssertLessThan(intro ?? 99, mic ?? 0)
        XCTAssertFalse(machine.hangUp(now: at(1)).contains(.playIntro))
        let ring = call("c9", agentId: "hb", direction: .outgoing, status: .ringing)
        XCTAssertFalse(machine.accept(ring, now: at(2)).contains(.playIntro))
        _ = machine.hangUp(now: at(3))
        XCTAssertFalse(machine.rejoin(call("c7"), now: at(4)).contains(.playIntro))
        var offline = CallMachine()
        XCTAssertFalse(offline.start(agentId: "rvn", now: t0).contains(.playIntro))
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
        XCTAssertEqual(machine.toggleMute(), [.setMuted(true), .duck(false)])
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

    func testTheCallDiagFrame() throws {
        let frame = ClientFrame.callDiag(agentId: "rvn", callId: "c7", event: "first-frame", detail: "ms=120")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(frame.encoded().utf8)) as? [String: String])
        XCTAssertEqual(object, ["t": "call.diag", "agentId": "rvn", "callId": "c7", "event": "first-frame", "detail": "ms=120"])
    }
}
