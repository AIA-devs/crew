import Foundation
import XCTest
@testable import CrewKit

final class AudioRingbackTests: XCTestCase {
    func testItRingsOneSecondInEveryThree() {
        let ringback = Ringback(startedAt: 10)
        XCTAssertEqual(Ringback.cycleSeconds, 3, accuracy: 1e-9)
        XCTAssertEqual(Ringback.gapSeconds, 0.15, accuracy: 1e-9)
        XCTAssertEqual(Ringback.maxSeconds, 150)
        XCTAssertFalse(ringback.sounding(at: 9.9))
        XCTAssertTrue(ringback.sounding(at: 10))
        XCTAssertTrue(ringback.sounding(at: 10.9))
        XCTAssertFalse(ringback.sounding(at: 11.1))
        XCTAssertFalse(ringback.sounding(at: 12.9))
        XCTAssertTrue(ringback.sounding(at: 13.2))
        XCTAssertFalse(ringback.sounding(at: 14.5))
    }

    func testAPickUpDuringTheFirstToneLetsItPlayItsFullSecond() {
        let pickUp = Ringback(startedAt: 10).pickUp(now: 10.3)
        XCTAssertEqual(pickUp.toneEnd, 11, accuracy: 1e-9)
        XCTAssertFalse(pickUp.cut)
        XCTAssertEqual(pickUp.stopAt, 11.03, accuracy: 1e-9)
        XCTAssertEqual(pickUp.clickAt, 10 + Tones.pickupAt, accuracy: 1e-9)
        XCTAssertEqual(pickUp.resumeAt, 11.31, accuracy: 1e-9)
    }

    func testAPickUpDuringALaterToneCutsItShort() {
        let pickUp = Ringback(startedAt: 10).pickUp(now: 13.4)
        XCTAssertTrue(pickUp.cut)
        XCTAssertEqual(pickUp.toneEnd, 13.45, accuracy: 1e-9)
        XCTAssertEqual(pickUp.stopAt, 13.45, accuracy: 1e-9)
        XCTAssertEqual(pickUp.clickAt, 13.6, accuracy: 1e-9)
        XCTAssertEqual(pickUp.resumeAt, 13.76, accuracy: 1e-9)
        XCTAssertLessThanOrEqual(Ringback.fadeSeconds, Ringback.cutSeconds)
    }

    func testAPickUpBetweenTonesClicksAt150msAndResumesRightAfterTheClick() {
        for now in [11.5, 15.9, 101.5] {
            let pickUp = Ringback(startedAt: 10).pickUp(now: now)
            XCTAssertFalse(pickUp.cut)
            XCTAssertEqual(pickUp.toneEnd, now, accuracy: 1e-9)
            XCTAssertEqual(pickUp.stopAt, now, accuracy: 1e-9)
            XCTAssertEqual(pickUp.clickAt, now + 0.15, accuracy: 1e-9)
            XCTAssertEqual(pickUp.resumeAt, pickUp.clickAt + Tones.clickSeconds + 0.1, accuracy: 1e-9)
        }
    }
}
