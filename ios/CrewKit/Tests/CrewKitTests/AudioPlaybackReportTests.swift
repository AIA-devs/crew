import Foundation
import XCTest
@testable import CrewKit

final class AudioPlaybackReportTests: XCTestCase {
    private func play(_ report: inout PlaybackReport, item: Int?, token: Int, at now: TimeInterval, seconds: TimeInterval = 0.25) -> [String] {
        let lines = report.arrived(item: item, token: token, now: now)
        report.decoded(token: token, duration: seconds, decodeSeconds: 0.002)
        report.scheduled(token: token, now: now)
        return lines
    }

    func testAnItemThatPlaysThroughIsReportedOnceTheSoundHasBeenQuietForTwoSeconds() {
        var report = PlaybackReport()
        XCTAssertEqual(play(&report, item: 4, token: 1, at: 0), [])
        XCTAssertEqual(play(&report, item: 4, token: 2, at: 0.05), [])
        XCTAssertEqual(play(&report, item: 4, token: 3, at: 0.1), [])
        XCTAssertEqual(report.ended(token: 1, now: 0.18, idle: false), [])
        XCTAssertEqual(report.ended(token: 2, now: 0.36, idle: false), [])
        XCTAssertEqual(report.ended(token: 3, now: 0.54, idle: true), [])
        XCTAssertEqual(report.tick(now: 2.5), [], "not yet two seconds of quiet")
        XCTAssertEqual(report.tick(now: 2.6), ["item=4 chunks=3 audio=0.75s arrive=0.10s maxArriveGapMs=50 gaps=0 gapMs=0 maxGapMs=0 played=0.54s waitMaxMs=0 decodeMaxMs=2"])
        XCTAssertEqual(report.open, 0)
        XCTAssertEqual(report.tick(now: 5), [])
    }

    func testTheSoundRunningOutWhileTheSameItemStillArrivesIsAGap() {
        var report = PlaybackReport()
        _ = play(&report, item: 4, token: 1, at: 0)
        _ = report.ended(token: 1, now: 0.18, idle: true)
        _ = play(&report, item: 4, token: 2, at: 0.6)
        _ = report.ended(token: 2, now: 0.78, idle: true)
        _ = play(&report, item: 4, token: 3, at: 0.8)
        _ = report.ended(token: 3, now: 0.98, idle: true)
        let lines = report.tick(now: 3)
        XCTAssertEqual(lines.count, 1)
        XCTAssertTrue(lines[0].contains("gaps=1 gapMs=420 maxGapMs=420"), lines[0])
        XCTAssertTrue(lines[0].contains("maxArriveGapMs=600"), lines[0])
    }

    func testAPauseBeforeTheNextItemIsNotAGapButIsReportedAsTheWaitBeforeIt() {
        var report = PlaybackReport()
        _ = play(&report, item: 4, token: 1, at: 0)
        _ = report.ended(token: 1, now: 1, idle: true)
        let lines = play(&report, item: 5, token: 2, at: 1.5)
        XCTAssertEqual(lines.count, 1, "the finished item is reported when the next one starts")
        XCTAssertTrue(lines[0].hasPrefix("item=4 "), lines[0])
        _ = report.ended(token: 2, now: 1.7, idle: true)
        let next = report.tick(now: 4)
        XCTAssertEqual(next.count, 1)
        XCTAssertTrue(next[0].hasPrefix("item=5 chunks=1 "), next[0])
        XCTAssertTrue(next[0].contains("gaps=0 gapMs=0 maxGapMs=0 beforeMs=500"), next[0])
    }

    func testAnItemThatGoesOnAfterItWasReportedCountsTheWholeSilenceAsAGap() {
        var report = PlaybackReport()
        _ = play(&report, item: 4, token: 1, at: 0)
        _ = report.ended(token: 1, now: 1, idle: true)
        XCTAssertEqual(report.tick(now: 3.1).count, 1)
        _ = play(&report, item: 4, token: 2, at: 3.5)
        _ = report.ended(token: 2, now: 3.7, idle: true)
        let lines = report.tick(now: 6)
        XCTAssertEqual(lines.count, 1)
        XCTAssertTrue(lines[0].contains("gaps=1 gapMs=2500 maxGapMs=2500"), lines[0])
        XCTAssertFalse(lines[0].contains("beforeMs"), lines[0])
    }

    func testAnItemArrivingWhileTheLastOneStillPlaysIsReportedWhenTheLastOneEnds() {
        var report = PlaybackReport()
        _ = play(&report, item: 4, token: 1, at: 0)
        XCTAssertEqual(play(&report, item: 5, token: 2, at: 0.1), [], "item 4 is still playing")
        let lines = report.ended(token: 1, now: 0.25, idle: false)
        XCTAssertEqual(lines.count, 1)
        XCTAssertTrue(lines[0].hasPrefix("item=4 chunks=1 "), lines[0])
        XCTAssertEqual(report.open, 1)
    }

    func testStoppedPlaybackReportsWhatWasCut() {
        var report = PlaybackReport()
        _ = play(&report, item: 6, token: 1, at: 0)
        _ = play(&report, item: 6, token: 2, at: 0.05)
        _ = report.ended(token: 1, now: 0.2, idle: false)
        let lines = report.stopped(now: 0.3)
        XCTAssertEqual(lines.count, 1)
        XCTAssertTrue(lines[0].hasSuffix(" cut=true"), lines[0])
        XCTAssertEqual(report.open, 0)
        XCTAssertEqual(report.stopped(now: 1), [])
    }

    func testDuckingFailedDecodingDeferredChunksAndWaitingAreCounted() {
        var report = PlaybackReport()
        _ = report.arrived(item: 7, token: 1, now: 0)
        report.decoded(token: 1, duration: 0.25, decodeSeconds: 0.004)
        report.deferred(token: 1)
        report.deferred(token: 1)
        report.scheduled(token: 1, now: 0.3)
        _ = report.arrived(item: 7, token: 2, now: 0.35)
        report.decoded(token: 2, duration: nil, decodeSeconds: 0.001)
        _ = report.ended(token: 2, now: 0.35, idle: false)
        report.duck(true, now: 0.4)
        report.duck(true, now: 0.45)
        report.duck(false, now: 0.7)
        _ = report.ended(token: 1, now: 0.55, idle: true)
        let line = report.tick(now: 3)[0]
        XCTAssertTrue(line.contains("waitMaxMs=300 decodeMaxMs=4 deferred=1 failed=1 ducks=1 duckMs=300"), line)
    }

    func testChunksMovedBySuspendedPlaybackStayWithTheirItem() {
        var report = PlaybackReport()
        _ = play(&report, item: 8, token: 1, at: 0)
        _ = play(&report, item: 8, token: 2, at: 0.05)
        report.suspended([2: 10])
        _ = report.ended(token: 10, now: 2, idle: true)
        let line = report.tick(now: 4.5)[0]
        XCTAssertTrue(line.hasPrefix("item=8 chunks=2 "), line)
        XCTAssertTrue(line.hasSuffix(" suspends=1"), line)
    }

    func testChunksWithoutAnItemFromAnOlderServerFormOneReport() {
        var report = PlaybackReport()
        _ = play(&report, item: nil, token: 1, at: 0)
        _ = play(&report, item: nil, token: 2, at: 0.1)
        _ = report.ended(token: 1, now: 0.2, idle: false)
        _ = report.ended(token: 2, now: 0.4, idle: true)
        let lines = report.tick(now: 2.5)
        XCTAssertEqual(lines.count, 1)
        XCTAssertTrue(lines[0].hasPrefix("item=- chunks=2 "), lines[0])
    }
}
