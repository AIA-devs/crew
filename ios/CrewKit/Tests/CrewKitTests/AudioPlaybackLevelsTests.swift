import Foundation
import XCTest
@testable import CrewKit

final class AudioPlaybackLevelsTests: XCTestCase {
    let rate: Double = 24000

    func tone(_ seconds: Double, amplitude: Double = 0.1) -> [Float] {
        (0..<Int(seconds * rate)).map { Float(amplitude * sin(2 * Double.pi * 300 * Double($0) / rate)) }
    }

    func silence(_ seconds: Double) -> [Float] {
        [Float](repeating: 0, count: Int(seconds * rate))
    }

    func testClipsAreLaidBackToBack() {
        var levels = PlaybackLevels()
        levels.add(tone(0.5), sampleRate: rate, rate: 1, now: 10)
        XCTAssertEqual(levels.end, 10.5, accuracy: 1e-9)
        levels.add(tone(0.5), sampleRate: rate, rate: 1, now: 10.1)
        XCTAssertEqual(levels.end, 11, accuracy: 1e-9)
        XCTAssertEqual(levels.level(at: 9.99), 0)
        XCTAssertGreaterThan(levels.level(at: 10.25), 0.5)
        XCTAssertGreaterThan(levels.level(at: 10.75), 0.5)
        XCTAssertEqual(levels.level(at: 11.01), 0)
    }

    func testAGapStartsTheNextClipAtNow() {
        var levels = PlaybackLevels()
        levels.add(tone(0.2), sampleRate: rate, rate: 1, now: 10)
        levels.add(tone(0.2), sampleRate: rate, rate: 1, now: 11)
        XCTAssertEqual(levels.end, 11.2, accuracy: 1e-9)
        XCTAssertGreaterThan(levels.level(at: 10.1), 0.5)
        XCTAssertEqual(levels.level(at: 10.5), 0)
        XCTAssertGreaterThan(levels.level(at: 11.1), 0.5)
        XCTAssertEqual(levels.level(at: 11.25), 0)
    }

    func testTheSpeechRateShortensTheTimeline() {
        var levels = PlaybackLevels()
        levels.add(silence(0.5) + tone(0.5), sampleRate: rate, rate: 2, now: 10)
        XCTAssertEqual(levels.end, 10.5, accuracy: 1e-9)
        XCTAssertEqual(levels.level(at: 10.2), 0)
        XCTAssertGreaterThan(levels.level(at: 10.3), 0.5)
        XCTAssertGreaterThan(levels.level(at: 10.49), 0.5)
        XCTAssertEqual(levels.level(at: 10.55), 0)
        levels.add(tone(0.3), sampleRate: rate, rate: 1.5, now: 10.1)
        XCTAssertEqual(levels.end, 10.7, accuracy: 1e-9)
    }

    func testSilentAndLoudWindowsOf10ms() {
        var levels = PlaybackLevels()
        levels.add(silence(0.01) + tone(0.01, amplitude: 0.05) + silence(0.08) + tone(0.1, amplitude: 0.5), sampleRate: rate, rate: 1, now: 0)
        XCTAssertEqual(levels.level(at: 0.005), 0)
        XCTAssertEqual(levels.level(at: 0.015), AudioLevel.playbackLevel(rms: 0.05 / 2.0.squareRoot()), accuracy: 0.01)
        XCTAssertEqual(levels.level(at: 0.025), 0)
        XCTAssertEqual(levels.level(at: 0.095), 0)
        XCTAssertEqual(levels.level(at: 0.15), 1)
        XCTAssertLessThan(levels.level(at: 0.015), levels.level(at: 0.15))
    }

    func testResetClearsTheTimeline() {
        var levels = PlaybackLevels()
        levels.add(tone(1), sampleRate: rate, rate: 1, now: 10)
        levels.reset()
        XCTAssertEqual(levels.level(at: 10.5), 0)
        levels.add(tone(0.2), sampleRate: rate, rate: 1, now: 10.1)
        XCTAssertEqual(levels.end, 10.3, accuracy: 1e-9)
        XCTAssertGreaterThan(levels.level(at: 10.2), 0.5)
        XCTAssertEqual(levels.level(at: 10.5), 0)
    }

    func testClipsThatEndedAreDropped() {
        var levels = PlaybackLevels()
        for step in 0..<50 {
            levels.add(tone(0.1), sampleRate: rate, rate: 1, now: Double(step) * 5)
        }
        XCTAssertEqual(levels.clipCount, 1)
        levels.add(tone(0.1), sampleRate: rate, rate: 1, now: 245.05)
        XCTAssertEqual(levels.clipCount, 2)
        XCTAssertGreaterThan(levels.level(at: 245.05), 0.5)
        XCTAssertGreaterThan(levels.level(at: 245.15), 0.5)
        levels.add([], sampleRate: rate, rate: 1, now: 300)
        XCTAssertEqual(levels.clipCount, 0)
    }
}
