import Foundation
import XCTest
@testable import CrewKit

final class AudioRecoveryTests: XCTestCase {
    func testABurstOfNotificationsIsCheckedOnceAfterItSettles() {
        var recovery = AudioRecovery()
        XCTAssertNil(recovery.dueAt)
        XCTAssertEqual(recovery.note(.route(3), now: 10), 10.35, accuracy: 1e-9)
        XCTAssertEqual(recovery.note(.configuration, now: 10.1), 10.45, accuracy: 1e-9)
        XCTAssertEqual(recovery.note(.route(8), now: 10.2), 10.55, accuracy: 1e-9)
        XCTAssertFalse(recovery.isDue(now: 10.5))
        XCTAssertTrue(recovery.isDue(now: 10.55))
        XCTAssertEqual(recovery.reasons, "route:3,config,route:8")
        XCTAssertEqual(recovery.check(running: true, formatChanged: false, now: 10.6), .keep)
        XCTAssertFalse(recovery.waiting)
        XCTAssertEqual(recovery.total, 0)
    }

    func testEndlessNotificationsStillGetCheckedWithinTheCap() {
        var recovery = AudioRecovery()
        var due: TimeInterval = 0
        for index in 0..<20 {
            due = recovery.note(.route(8), now: Double(index) * 0.2)
        }
        XCTAssertEqual(due, AudioRecovery.maxSettleSeconds, accuracy: 1e-9)
        XCTAssertEqual(recovery.pending.count, AudioRecovery.maxPending)
        XCTAssertEqual(recovery.reasons, "route:8x\(AudioRecovery.maxPending)")
    }

    func testAStoppedEngineIsRestartedInPlace() {
        var recovery = AudioRecovery()
        recovery.note(.route(3), now: 0)
        XCTAssertEqual(recovery.check(running: false, formatChanged: false, now: 0.4), .restart)
        recovery.note(.route(8), now: 0.5)
        XCTAssertEqual(recovery.check(running: true, formatChanged: false, now: 0.9), .keep)
        XCTAssertEqual(recovery.total, 1)
        XCTAssertEqual(recovery.step, 0)
        XCTAssertTrue(recovery.voiceProcessing)
    }

    func testARunningEngineWithANewInputFormatIsRestarted() {
        var recovery = AudioRecovery()
        recovery.note(.configuration, now: 0)
        XCTAssertEqual(recovery.check(running: true, formatChanged: true, now: 0.4), .restart)
    }

    func testAnEngineThatKeepsStoppingEscalatesThenGivesUp() {
        var recovery = AudioRecovery()
        var actions: [AudioRecoveryAction] = []
        var now: TimeInterval = 0
        for _ in 0..<10 {
            recovery.note(.route(8), now: now)
            actions.append(recovery.check(running: false, formatChanged: false, now: now + 0.4))
            now += 0.5
        }
        XCTAssertEqual(actions, [
            .restart, .restart, .restart,
            .rebuild(voiceProcessing: true), .restart, .restart,
            .rebuild(voiceProcessing: false), .restart, .restart,
            .giveUp,
        ])
        XCTAssertFalse(recovery.voiceProcessing)
        XCTAssertEqual(recovery.total, 9)
    }

    func testAQuietWindowForgetsTheEscalationButNotADroppedVoiceProcessing() {
        var recovery = AudioRecovery()
        recovery.note(.configuration, now: 0)
        XCTAssertEqual(recovery.check(running: false, formatChanged: false, now: 0.4), .restart)
        XCTAssertEqual(recovery.failed(now: 0.5), .rebuild(voiceProcessing: true))
        XCTAssertEqual(recovery.failed(now: 0.6), .rebuild(voiceProcessing: false))
        XCTAssertEqual(recovery.step, 2)
        recovery.note(.route(1), now: 30)
        XCTAssertEqual(recovery.check(running: false, formatChanged: false, now: 30.4), .restart)
        XCTAssertEqual(recovery.step, 0)
        XCTAssertFalse(recovery.voiceProcessing)
        XCTAssertEqual(recovery.failed(now: 30.5), .rebuild(voiceProcessing: false))
    }

    func testRestartsSpreadOverTimeDoNotEscalate() {
        var recovery = AudioRecovery()
        var now: TimeInterval = 0
        for _ in 0..<8 {
            recovery.note(.route(1), now: now)
            XCTAssertEqual(recovery.check(running: false, formatChanged: false, now: now + 0.4), .restart)
            now += 4
        }
        XCTAssertEqual(recovery.step, 0)
        XCTAssertEqual(recovery.recent(now: now), 2)
    }

    func testAFailedRestartRebuildsThenDropsVoiceProcessingThenGivesUp() {
        var recovery = AudioRecovery()
        recovery.note(.configuration, now: 0)
        XCTAssertEqual(recovery.check(running: false, formatChanged: false, now: 0.4), .restart)
        XCTAssertEqual(recovery.failed(now: 0.5), .rebuild(voiceProcessing: true))
        XCTAssertEqual(recovery.failed(now: 0.6), .rebuild(voiceProcessing: false))
        XCTAssertEqual(recovery.failed(now: 0.7), .giveUp)
    }

    func testAMediaResetRebuildsWithoutEscalating() {
        var recovery = AudioRecovery()
        recovery.note(.mediaReset, now: 0)
        recovery.note(.route(8), now: 0.1)
        XCTAssertEqual(recovery.check(running: true, formatChanged: false, now: 0.5), .rebuild(voiceProcessing: true))
        XCTAssertEqual(recovery.step, 0)
        recovery.note(.route(8), now: 1)
        XCTAssertEqual(recovery.check(running: false, formatChanged: false, now: 1.4), .restart)
    }

    func testASilentlyStoppedEngineIsRestartedLikeAnyOtherChange() {
        var recovery = AudioRecovery()
        recovery.note(.stopped, now: 0)
        recovery.note(.foreground, now: 0.1)
        XCTAssertEqual(recovery.reasons, "stopped,active")
        XCTAssertEqual(recovery.check(running: false, formatChanged: false, now: 0.5), .restart)
    }

    func testClearDropsPendingNotifications() {
        var recovery = AudioRecovery()
        recovery.note(.foreground, now: 0)
        XCTAssertTrue(recovery.waiting)
        recovery.clear()
        XCTAssertFalse(recovery.waiting)
        XCTAssertNil(recovery.dueAt)
        XCTAssertEqual(recovery.reasons, "-")
    }

    func testAShortInterruptionResumesWithoutACard() {
        var interruption = AudioInterruption()
        XCTAssertEqual(interruption.began(reason: 0, now: 5), 8)
        XCTAssertNil(interruption.began(reason: 0, now: 5.5))
        XCTAssertTrue(interruption.interrupted)
        XCTAssertEqual(interruption.ended(shouldResume: true, appActive: true, now: 6), .now)
        XCTAssertFalse(interruption.cardDue(now: 9))
        XCTAssertEqual(interruption.ms(now: 6.2), 1200)
        XCTAssertFalse(interruption.resumed())
        XCTAssertFalse(interruption.interrupted)
    }

    func testAnInterruptionEndingWithoutShouldResumeStillResumesWhileActive() {
        var interruption = AudioInterruption()
        _ = interruption.began(reason: nil, now: 0)
        XCTAssertEqual(interruption.ended(shouldResume: false, appActive: true, now: 1), .now)
    }

    func testAnInterruptionEndingInTheBackgroundWaitsForTheApp() {
        var interruption = AudioInterruption()
        _ = interruption.began(reason: 1, now: 0)
        XCTAssertEqual(interruption.ended(shouldResume: false, appActive: false, now: 1), .whenActive)
        XCTAssertFalse(interruption.cardDue(now: 10))
        XCTAssertEqual(interruption.becameActive(), .now)
        XCTAssertEqual(interruption.ended(shouldResume: true, appActive: false, now: 2), .now)
    }

    func testALongInterruptionShowsTheCardOnceAndClearsItOnResume() {
        var interruption = AudioInterruption()
        _ = interruption.began(reason: 0, now: 0)
        XCTAssertFalse(interruption.cardDue(now: 2.9))
        XCTAssertTrue(interruption.cardDue(now: 3))
        interruption.showCard()
        XCTAssertFalse(interruption.cardDue(now: 4))
        XCTAssertEqual(interruption.ended(shouldResume: true, appActive: true, now: 30), .now)
        XCTAssertTrue(interruption.resumed())
        XCTAssertEqual(interruption.becameActive(), .ignore)
    }

    func testAFailedResumeShowsTheCardOnlyAfterTheGrace() {
        var interruption = AudioInterruption()
        _ = interruption.began(reason: 0, now: 0)
        XCTAssertEqual(interruption.becameActive(), .now)
        XCTAssertFalse(interruption.resumeFailed(now: 1))
        XCTAssertTrue(interruption.cardDue(now: 3))
        XCTAssertTrue(interruption.resumeFailed(now: 3.5))
        XCTAssertFalse(interruption.resumeFailed(now: 4))
        XCTAssertTrue(interruption.interrupted)
    }

    func testAnEndWithoutABeginIsIgnored() {
        var interruption = AudioInterruption()
        XCTAssertEqual(interruption.ended(shouldResume: true, appActive: true, now: 1), .ignore)
        XCTAssertEqual(interruption.becameActive(), .ignore)
        XCTAssertFalse(interruption.resumeFailed(now: 9))
    }

    func testSessionErrorsReadAsFourCharCodes() {
        XCTAssertEqual(AudioFailure.fourCC(561_017_449), "!pri")
        XCTAssertEqual(AudioFailure.fourCC(560_557_684), "!int")
        XCTAssertEqual(AudioFailure.fourCC(2_003_329_396), "what")
        XCTAssertNil(AudioFailure.fourCC(-10868))
        XCTAssertNil(AudioFailure.fourCC(3))
        XCTAssertEqual(AudioFailure.describe(domain: "NSOSStatusErrorDomain", code: 561_017_449), "NSOSStatusErrorDomain:561017449'!pri'")
        XCTAssertEqual(AudioFailure.describe(domain: "com.apple.coreaudio.avfaudio", code: -10868), "com.apple.coreaudio.avfaudio:-10868")
    }

    func testAnotherAppHoldingTheAudioIsAnInterruptionOtherFailuresAreUnavailable() {
        XCTAssertEqual(AudioFailure.problem(code: 561_017_449), .interrupted)
        XCTAssertEqual(AudioFailure.problem(code: 560_557_684), .interrupted)
        XCTAssertEqual(AudioFailure.problem(code: 561_145_187), .interrupted)
        XCTAssertEqual(AudioFailure.problem(code: -10868), .unavailable)
        XCTAssertEqual(AudioFailure.problem(code: 2_003_329_396), .unavailable)
        XCTAssertFalse(AudioFailure.retriesWithoutVoiceProcessing(code: 561_017_449))
        XCTAssertTrue(AudioFailure.retriesWithoutVoiceProcessing(code: -10868))
    }

    func testARecoveredMicClearsTheProblemCard() {
        var machine = CallMachine()
        _ = machine.connection(.open)
        _ = machine.start(agentId: "rvn", clientId: "k1", now: Date(timeIntervalSince1970: 0))
        let token = machine.micToken
        _ = machine.micOpened(token: token)
        _ = machine.micFailed(token: token, problem: .interrupted)
        XCTAssertEqual(machine.session?.micProblem, .interrupted)
        XCTAssertEqual(machine.micRecovered(token: token + 1, flowing: true), [])
        XCTAssertEqual(machine.session?.mic, .error)
        XCTAssertEqual(machine.micRecovered(token: token, flowing: true), [])
        XCTAssertEqual(machine.session?.mic, .on)
        XCTAssertNil(machine.session?.micProblem)
    }

    func testARecoveredMicBeforeTheFirstFrameIsStillStarting() {
        var machine = CallMachine()
        _ = machine.connection(.open)
        _ = machine.start(agentId: "rvn", clientId: "k1", now: Date(timeIntervalSince1970: 0))
        let token = machine.micToken
        _ = machine.micFailed(token: token, problem: .interrupted)
        _ = machine.micRecovered(token: token, flowing: false)
        XCTAssertEqual(machine.session?.mic, .starting)
        XCTAssertNil(machine.session?.micProblem)
        _ = machine.micStalled(token: token, note: "No sound")
        XCTAssertEqual(machine.session?.micNote, "No sound")
    }

    func testRearmRestartsTheNoAudioClockOnlyBeforeTheFirstFrame() {
        let capture = CallCapture(startedAt: 0)
        capture.captureStarted(inputRate: 48000, now: 0)
        XCTAssertEqual(capture.watch(now: 3).count, 2)
        capture.rearm(now: 6)
        XCTAssertTrue(capture.watch(now: 8).isEmpty)
        XCTAssertEqual(capture.watch(now: 9).count, 2)
        XCTAssertEqual(capture.watch(now: 14.1).last, .noAudio)
        capture.rearm(now: 20)
        XCTAssertTrue(capture.watch(now: 40).isEmpty)
    }
}
