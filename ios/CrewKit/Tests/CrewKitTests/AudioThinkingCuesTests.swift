import Foundation
import XCTest
@testable import CrewKit

final class AudioThinkingCuesTests: XCTestCase {
    func testASoftCueSaysHisPhraseWasTakenWhenTheCallTurnsToThinkingRightAfterItWasSentAndOnlyThen() {
        var cues = ThinkingCues()
        XCTAssertEqual(cues.phaseChanged(.listening, now: 0), [])
        cues.utteranceSent(now: 1)
        XCTAssertEqual(cues.phaseChanged(.thinking, now: 1.3), [.accept])
        XCTAssertEqual(cues.phaseChanged(.thinking, now: 1.4), [], "no second cue while it stays thinking")
        XCTAssertEqual(cues.phaseChanged(.speaking, now: 4), [])
        XCTAssertEqual(cues.phaseChanged(.thinking, now: 6), [], "thinking again after the agent spoke is not a new phrase of his")
        cues.utteranceSent(now: 10)
        XCTAssertEqual(cues.phaseChanged(.listening, now: 10.1), [])
        XCTAssertEqual(cues.phaseChanged(.thinking, now: 10 + ThinkingCues.acceptWindow + 0.001), [], "too long after it was sent to belong to it")
    }

    func testWhileTheAgentThinksForLongAQuietTickComesEvery2sFrom3sOnAndStopsWhenAnythingIsHeardOrThePhaseChanges() {
        var cues = ThinkingCues()
        cues.utteranceSent(now: 0)
        _ = cues.phaseChanged(.thinking, now: 0.1)
        XCTAssertEqual(cues.poll(now: 0.1 + ThinkingCues.tickAfter - 0.001, busy: false), [])
        XCTAssertEqual(cues.poll(now: 0.1 + ThinkingCues.tickAfter, busy: false), [.tick])
        XCTAssertEqual(cues.poll(now: 0.1 + ThinkingCues.tickAfter + ThinkingCues.tickEvery - 0.001, busy: false), [])
        XCTAssertEqual(cues.poll(now: 0.1 + ThinkingCues.tickAfter + ThinkingCues.tickEvery, busy: false), [.tick])
        XCTAssertEqual(cues.poll(now: 10, busy: true), [], "nothing over the agent's voice or his speech")
        XCTAssertEqual(cues.poll(now: 10 + ThinkingCues.tickAfter - 0.001, busy: false), [], "and the wait starts again after it")
        XCTAssertEqual(cues.poll(now: 10 + ThinkingCues.tickAfter, busy: false), [.tick])
        cues.quiet(now: 20)
        XCTAssertEqual(cues.poll(now: 20 + ThinkingCues.tickAfter - 0.001, busy: false), [])
        _ = cues.phaseChanged(.speaking, now: 21)
        XCTAssertEqual(cues.poll(now: 60, busy: false), [], "no tick once the agent speaks")
        _ = cues.phaseChanged(.thinking, now: 61)
        cues.reset()
        XCTAssertEqual(cues.poll(now: 90, busy: false), [], "nothing after the call")
    }

    func testTheCuesAreShortAndQuietNextToTheAgentsVoice() {
        XCTAssertEqual(ThinkingCues.acceptWindow, 8)
        XCTAssertEqual(ThinkingCues.tickAfter, 3)
        XCTAssertEqual(ThinkingCues.tickEvery, 2)
        for cue in ThinkingCue.allCases {
            for note in cue.notes {
                XCTAssertLessThanOrEqual(note.level, 0.06, "\(note.hz) Hz at \(note.level)")
                XCTAssertLessThanOrEqual(note.at + note.seconds, 0.25)
            }
        }
        XCTAssertEqual(ThinkingCue.accept.notes.map(\.hz), [659.25, 987.77])
        XCTAssertEqual(ThinkingCue.tick.notes.map(\.hz), [587.33])
    }

    func testTheRenderedCuesAreSoftNotesThatFadeInAndOut() {
        let rate = 24000
        let accept = Tones.cue(.accept, sampleRate: rate)
        XCTAssertEqual(accept.count, 5400)
        let acceptPeak = accept.map { abs($0) }.max() ?? 0
        XCTAssertGreaterThan(acceptPeak, 0.05)
        XCTAssertLessThanOrEqual(acceptPeak, 0.0605)
        XCTAssertGreaterThan(AudioLevel.rms(Array(accept[Int(0.1 * 24000)..<Int(0.14 * 24000)])), 0.005)
        let tick = Tones.cue(.tick, sampleRate: rate)
        XCTAssertEqual(tick.count, 1680)
        let tickPeak = tick.map { abs($0) }.max() ?? 0
        XCTAssertGreaterThan(tickPeak, 0.03)
        XCTAssertLessThanOrEqual(tickPeak, 0.0355)
        for samples in [accept, tick] {
            XCTAssertLessThan(abs(samples[0]), 0.001)
            XCTAssertLessThan(AudioLevel.rms(Array(samples[(samples.count - 48)..<samples.count])), 0.001)
        }
        var crossings = 0
        for index in 1..<tick.count where (tick[index - 1] < 0) != (tick[index] < 0) {
            crossings += 1
        }
        XCTAssertEqual(Double(crossings) / 0.07 / 2, 587.33, accuracy: 20)
        XCTAssertEqual(Tones.cue(.tick, sampleRate: rate), tick)
    }
}
