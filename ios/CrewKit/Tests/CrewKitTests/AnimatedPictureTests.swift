import XCTest
@testable import CrewKit

final class AnimatedPictureTests: XCTestCase {
    func testOnlyGIFAPNGAndWebPWithSeveralFramesAnimate() {
        XCTAssertTrue(AnimatedPicture.isAnimated(type: "com.compuserve.gif", frames: 2))
        XCTAssertTrue(AnimatedPicture.isAnimated(type: "public.png", frames: 12))
        XCTAssertTrue(AnimatedPicture.isAnimated(type: "org.webmproject.webp", frames: 3))
        XCTAssertFalse(AnimatedPicture.isAnimated(type: "com.compuserve.gif", frames: 1))
        XCTAssertFalse(AnimatedPicture.isAnimated(type: "public.heic", frames: 3))
        XCTAssertFalse(AnimatedPicture.isAnimated(type: "public.jpeg", frames: 2))
        XCTAssertFalse(AnimatedPicture.isAnimated(type: nil, frames: 5))
    }

    func testDelaysFollowTheBrowsers() {
        XCTAssertEqual(AnimatedPicture.delay(unclamped: 0.04, clamped: 0.1), 0.04)
        XCTAssertEqual(AnimatedPicture.delay(unclamped: 0, clamped: 0.1), 0.1)
        XCTAssertEqual(AnimatedPicture.delay(unclamped: 0.01, clamped: 0.1), 0.1)
        XCTAssertEqual(AnimatedPicture.delay(unclamped: 0.02, clamped: 0.1), 0.02)
        XCTAssertEqual(AnimatedPicture.delay(unclamped: nil, clamped: 0.5), 0.5)
        XCTAssertEqual(AnimatedPicture.delay(unclamped: nil, clamped: nil), 0.1)
        XCTAssertEqual(AnimatedPicture.delay(unclamped: .nan, clamped: 0.3), 0.3)
    }

    func testSmallGIFKeepsItsSizeAndEveryFrame() {
        let plan = AnimatedPicture.plan(frames: 20, width: 480, height: 270, maxPixel: 900, budget: AnimatedPicture.bubbleBudget)
        XCTAssertEqual(plan.maxPixel, 480)
        XCTAssertEqual(plan.kept, Array(0..<20))
    }

    func testBigFramesShrinkToFitTheBudget() {
        let plan = AnimatedPicture.plan(frames: 100, width: 1000, height: 1000, maxPixel: 900, budget: 40 * 1024 * 1024)
        XCTAssertEqual(plan.kept.count, 100)
        XCTAssertLessThan(plan.maxPixel, 900)
        XCTAssertGreaterThan(plan.maxPixel, 300)
        XCTAssertLessThanOrEqual(100 * AnimatedPicture.frameBytes(width: 1000, height: 1000, maxPixel: plan.maxPixel), 40 * 1024 * 1024)
        XCTAssertGreaterThan(100 * AnimatedPicture.frameBytes(width: 1000, height: 1000, maxPixel: plan.maxPixel + 1), 40 * 1024 * 1024)
    }

    func testTooManyFramesDropFramesAtTheSmallestSize() {
        let plan = AnimatedPicture.plan(frames: 5000, width: 800, height: 800, maxPixel: 900, budget: 40 * 1024 * 1024)
        XCTAssertEqual(plan.maxPixel, AnimatedPicture.minPixel)
        let each = AnimatedPicture.frameBytes(width: 800, height: 800, maxPixel: AnimatedPicture.minPixel)
        XCTAssertLessThanOrEqual(plan.kept.count * each, 40 * 1024 * 1024)
        XCTAssertEqual(plan.kept.first, 0)
        let step = plan.kept[1] - plan.kept[0]
        XCTAssertGreaterThan(step, 1)
        XCTAssertEqual(plan.kept, Array(stride(from: 0, to: 5000, by: step)))
    }

    func testTinyGIFIsNeverScaledUp() {
        let plan = AnimatedPicture.plan(frames: 4, width: 2, height: 2, maxPixel: 2400, budget: AnimatedPicture.viewerBudget)
        XCTAssertEqual(plan, AnimationPlan(maxPixel: 2, kept: [0, 1, 2, 3]))
    }

    func testMergedDelaysKeepTheLength() {
        let merged = AnimatedPicture.merged(delays: [0.1, 0.2, 0.3, 0.4, 0.5], kept: [0, 2, 4])
        XCTAssertEqual(merged.count, 3)
        for (value, expected) in zip(merged, [0.3, 0.7, 0.5]) {
            XCTAssertEqual(value, expected, accuracy: 0.0001)
        }
        XCTAssertEqual(AnimatedPicture.merged(delays: [0.1, 0.1], kept: [0, 1]), [0.1, 0.1])
    }

    func testTrackRepeatsFramesForUnevenDelays() {
        let track = AnimatedPicture.track(delays: [0.1, 0.3, 0.2])
        XCTAssertEqual(track.slots, [0, 1, 1, 1, 2, 2])
        XCTAssertEqual(track.duration, 0.6, accuracy: 0.0001)
        let even = AnimatedPicture.track(delays: [0.5, 0.5])
        XCTAssertEqual(even.slots, [0, 1])
        XCTAssertEqual(even.duration, 1, accuracy: 0.0001)
    }

    func testTrackFallsBackToOneSlotPerFrameWhenTooFine() {
        let delays: [Double] = (0..<400).map { $0 % 2 == 0 ? 0.07 : 0.13 }
        let track = AnimatedPicture.track(delays: delays)
        XCTAssertEqual(track.slots, Array(0..<400))
        XCTAssertEqual(track.duration, 40, accuracy: 0.0001)
        XCTAssertEqual(AnimatedPicture.track(delays: []), AnimationTrack(slots: [], duration: 0))
    }
}
