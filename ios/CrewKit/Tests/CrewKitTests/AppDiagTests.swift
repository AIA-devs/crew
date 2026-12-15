import Foundation
import XCTest
@testable import CrewKit

final class AppDiagTests: XCTestCase {
    private func temporaryFile(_ name: String) -> URL {
        let folder: URL = FileManager.default.temporaryDirectory.appendingPathComponent("appdiag-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(name)
    }

    func testOutboxNumbersEventsAndStampsThemWithTheAppsClock() {
        let outbox = AppDiagOutbox(app: "mac", build: "0.1.0 (44)", launch: "a1b2c3d4", now: { Date(timeIntervalSince1970: 1_781_000_000.5) })
        XCTAssertTrue(outbox.add("launch", "Crew 0.1.0 (44)"))
        XCTAssertTrue(outbox.add("win", "zoom 1.15"))
        let events: [AppDiagEvent] = outbox.pending
        XCTAssertEqual(events.map(\.seq), [0, 1])
        XCTAssertEqual(events.map(\.event), ["launch", "win"])
        XCTAssertEqual(events[0].at, 1_781_000_000_500)
        XCTAssertEqual(events[0].app, "mac")
        XCTAssertEqual(events[0].launch, "a1b2c3d4")
    }

    func testOutboxDropsARepeatOnlyWhenAskedToDedupe() {
        let outbox = AppDiagOutbox(app: "mac", build: "1", launch: "l")
        XCTAssertTrue(outbox.add("win", "same", dedupe: true))
        XCTAssertFalse(outbox.add("win", "same", dedupe: true))
        XCTAssertTrue(outbox.add("win", "other", dedupe: true))
        XCTAssertTrue(outbox.add("win", "other"))
        XCTAssertEqual(outbox.pending.count, 3)
    }

    func testOutboxCapsEachEventPerLaunchAndSaysSoOnce() {
        let outbox = AppDiagOutbox(app: "mac", build: "1", launch: "l")
        let cap: Int = AppDiagOutbox.caps["hang"]!
        for index in 0..<(cap + 5) {
            outbox.add("hang", "n=\(index)")
        }
        let events: [AppDiagEvent] = outbox.pending
        XCTAssertEqual(events.filter { $0.event == "hang" }.count, cap)
        XCTAssertEqual(events.filter { $0.event == "limit" }.map(\.detail), ["no more hang events this launch: \(cap) logged"])
        XCTAssertTrue(outbox.add("launch", "still logged"))
    }

    func testOutboxCutsLongDetailAndKeepsTheNewestWhenFull() {
        let outbox = AppDiagOutbox(app: "iphone", build: "1", launch: "l")
        outbox.add("hang", String(repeating: "x", count: AppDiagOutbox.detailLimit + 50))
        XCTAssertEqual(outbox.pending[0].detail.count, AppDiagOutbox.detailLimit)
        XCTAssertTrue(outbox.pending[0].detail.hasSuffix("…"))
        for index in 0..<(AppDiagOutbox.queueLimit + 10) {
            outbox.add("event-\(index % 7)", "n=\(index)")
        }
        XCTAssertLessThanOrEqual(outbox.pending.count, AppDiagOutbox.queueLimit)
        XCTAssertNotEqual(outbox.pending.first?.event, "hang")
    }

    func testUnsentEventsSurviveARestartAndSentOnesAreGone() {
        let file: URL = temporaryFile("outbox.json")
        let first = AppDiagOutbox(app: "mac", build: "43", launch: "old", file: file)
        first.add("hang", "blocked")
        first.add("win", "zoom 1.15")
        first.sent(first.pending[0])
        first.save()
        let second = AppDiagOutbox(app: "mac", build: "44", launch: "new", file: file)
        XCTAssertEqual(second.pending.map(\.launch), ["old"])
        XCTAssertEqual(second.pending.map(\.event), ["win"])
        XCTAssertEqual(second.pending.first?.build, "43")
        second.sent(second.pending[0])
        second.save()
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    }

    func testAppDiagFrameCarriesTheEventWithWholeMilliseconds() {
        let event = AppDiagEvent(app: "mac", build: "0.1.0 (44)", launch: "a1b2c3d4", seq: 7, at: 1_781_000_000_123, event: "hang", detail: "line one\n0 Crew +0x10")
        let text: String = ClientFrame.appDiag(event).encoded()
        XCTAssertTrue(text.contains("\"at\":1781000000123"))
        let frame = jsonObject(text)
        XCTAssertEqual(frame["t"] as? String, "app.diag")
        XCTAssertEqual(frame["app"] as? String, "mac")
        XCTAssertEqual(frame["build"] as? String, "0.1.0 (44)")
        XCTAssertEqual(frame["launch"] as? String, "a1b2c3d4")
        XCTAssertEqual(frame["seq"] as? Int, 7)
        XCTAssertEqual(frame["event"] as? String, "hang")
        XCTAssertEqual(frame["detail"] as? String, "line one\n0 Crew +0x10")
    }

    func testRunRecordKeepsTheLastStepsAndRoundTrips() {
        var record = RunRecord(launch: "l", build: "44", startedAt: 1000)
        for index in 0..<(RunRecord.crumbLimit + 3) {
            record.crumb("step \(index)")
        }
        XCTAssertEqual(record.crumbs.count, RunRecord.crumbLimit)
        XCTAssertEqual(record.crumbs.first, "step 3")
        let file: URL = temporaryFile("run.json")
        record.save(file)
        XCTAssertEqual(RunRecord.load(file), record)
    }

    func testCrashMarkRoundTripsAndRejectsGarbage() {
        let data: Data = CrashMark.encode(signal: 5, frames: [0x1_0000_1234, 0x1_8000_0010])
        XCTAssertEqual(CrashMark.parse(data), CrashMark(signal: 5, frames: [0x1_0000_1234, 0x1_8000_0010]))
        XCTAssertNil(CrashMark.parse(Data(repeating: 0, count: 64)))
        XCTAssertNil(CrashMark.parse(Data()))
        XCTAssertEqual(CrashMark.name(11), "SIGSEGV")
    }

    func testCrashMarkKeepsADeepStack() {
        let frames: [UInt64] = (0..<200).map { (index: Int) -> UInt64 in 0x1_8000_0000 + UInt64(index) * 16 }
        XCTAssertEqual(CrashMark.parse(CrashMark.encode(signal: 6, frames: frames))?.frames, frames)
    }

    func testLongTextSplitsIntoPartsThatFitAnEvent() {
        let lines: [String] = (0..<300).map { (index: Int) -> String in "\(index) SwiftUI +0x12f77b4 " + String(repeating: "x", count: 100) }
        let parts: [String] = AppDiagText.parts(["crashed: SIGABRT"] + lines)
        XCTAssertGreaterThan(parts.count, 1)
        XCTAssertTrue(parts.allSatisfy { (part: String) -> Bool in part.count <= AppDiagOutbox.detailLimit })
        XCTAssertTrue(parts[0].hasPrefix("crashed: SIGABRT\n0 SwiftUI"))
        XCTAssertTrue(parts[1].hasPrefix("part 2 of \(parts.count)\n"))
        let joined: [String] = parts.enumerated().flatMap { (index: Int, part: String) -> [String] in
            Array(part.components(separatedBy: "\n").dropFirst(index == 0 ? 0 : 1))
        }
        XCTAssertEqual(joined, ["crashed: SIGABRT"] + lines)
        XCTAssertEqual(AppDiagText.parts(["short", "text"]), ["short\ntext"])
    }

    private func record(phase: String, clean: Bool = false) -> RunRecord {
        var record = RunRecord(launch: "a1b2", build: "0.1.0 (43)", startedAt: 1_781_000_000_000, phase: phase)
        record.beatAt = 1_781_000_000_000 + 754_000
        record.clean = clean
        record.memoryMB = 812
        record.bootTime = 1_780_990_000
        record.crumbs = ["active", "chat rvn"]
        record.lastWin = "zoom 1.15 · ui 1610x1065"
        return record
    }

    private let later: Date = Date(timeIntervalSince1970: 1_781_000_000 + 754 + 125)

    func testACleanQuitIsNotReported() {
        let verdict = PreviousRun.judge(record(phase: "background", clean: true), crash: nil, exception: nil, platform: "mac", now: later, bootTime: 1_780_990_000)
        XCTAssertEqual(verdict.outcome, .quit)
        XCTAssertFalse(verdict.report)
        XCTAssertEqual(verdict.summary, "quit normally after running 12m 34s")
    }

    func testACrashIsReportedWithItsSignalExceptionAndLastSteps() {
        let verdict = PreviousRun.judge(record(phase: "active"), crash: CrashMark(signal: 5, frames: [1]), exception: "NSInvalidArgumentException: bad", platform: "mac", now: later, bootTime: 1_780_990_000)
        XCTAssertEqual(verdict.outcome, .crash)
        XCTAssertTrue(verdict.report)
        XCTAssertTrue(verdict.summary.hasPrefix("crashed: SIGTRAP (a Swift runtime trap"))
        XCTAssertTrue(verdict.summary.hasSuffix("after running 12m 34s, while active"))
        XCTAssertEqual(verdict.lines.first, "exception: NSInvalidArgumentException: bad")
        XCTAssertTrue(verdict.lines.contains("last steps: active → chat rvn"))
        XCTAssertTrue(verdict.lines.contains("memory at the last heartbeat: 812 MB"))
        XCTAssertFalse(verdict.lines.contains { $0.contains("restarted") })
    }

    func testAKillDuringAHangSaysHowLongTheMainThreadWasHung() {
        var hung = record(phase: "active")
        hung.hangSince = 1_781_000_000_000 + 700_000
        hung.hangLast = 1_781_000_000_000 + 747_000
        hung.hangStack = "0 Crew +0x10"
        let verdict = PreviousRun.judge(hung, crash: nil, exception: nil, platform: "mac", now: later, bootTime: 1_780_990_000)
        XCTAssertEqual(verdict.outcome, .hung)
        XCTAssertTrue(verdict.report)
        XCTAssertEqual(verdict.summary, "ended while the main thread was hung for at least 47 s (force quit or killed), after running 12m 34s")
        XCTAssertEqual(verdict.lines.last, "0 Crew +0x10")
    }

    func testAMacRunThatVanishedIsReportedWithARestartNote() {
        let verdict = PreviousRun.judge(record(phase: "active"), crash: nil, exception: nil, platform: "mac", now: later, bootTime: 1_781_000_500)
        XCTAssertEqual(verdict.outcome, .vanished)
        XCTAssertTrue(verdict.report)
        XCTAssertTrue(verdict.summary.hasPrefix("ended without quitting while active (force quit"))
        XCTAssertTrue(verdict.summary.contains("last sign of life 2m 05s before this launch"))
        XCTAssertEqual(verdict.lines.last, "the Mac restarted since")
    }

    func testAnIPhoneRunEndedInTheBackgroundIsNormalButNotInFront() {
        let background = PreviousRun.judge(record(phase: "background"), crash: nil, exception: nil, platform: "iphone", now: later, bootTime: nil)
        XCTAssertEqual(background.outcome, .background)
        XCTAssertFalse(background.report)
        let front = PreviousRun.judge(record(phase: "active"), crash: nil, exception: nil, platform: "iphone", now: later, bootTime: nil)
        XCTAssertEqual(front.outcome, .vanished)
        XCTAssertTrue(front.report)
        XCTAssertTrue(front.summary.contains("swiped away"))
        let mac = PreviousRun.judge(record(phase: "background"), crash: nil, exception: nil, platform: "mac", now: later, bootTime: nil)
        XCTAssertEqual(mac.outcome, .vanished)
    }

    func testACrashBeforeTheFirstHeartbeatCountsUpToTheCrashTime() {
        var early = record(phase: "active")
        early.beatAt = early.startedAt
        let verdict = PreviousRun.judge(early, crash: CrashMark(signal: 5, frames: []), exception: nil, platform: "mac", now: later, bootTime: nil, crashAt: early.startedAt + 4_200)
        XCTAssertTrue(verdict.summary.hasSuffix("after running 4.2 s, while active"))
        let stale = PreviousRun.judge(early, crash: CrashMark(signal: 5, frames: []), exception: nil, platform: "mac", now: later, bootTime: nil, crashAt: early.startedAt - 60_000)
        XCTAssertTrue(stale.summary.hasSuffix("after running 0 ms, while active"))
    }

    func testSIGTERMIsATerminationNotACrash() {
        let verdict = PreviousRun.judge(record(phase: "inactive"), crash: CrashMark(signal: 15, frames: []), exception: nil, platform: "mac", now: later, bootTime: nil)
        XCTAssertEqual(verdict.outcome, .terminated)
        XCTAssertEqual(verdict.summary, "terminated by SIGTERM after running 12m 34s, while inactive")
        XCTAssertTrue(verdict.report)
        let background = PreviousRun.judge(record(phase: "background"), crash: CrashMark(signal: 15, frames: []), exception: nil, platform: "iphone", now: later, bootTime: nil)
        XCTAssertEqual(background.outcome, .terminated)
        XCTAssertFalse(background.report)
    }

    func testDurationsReadLikeAPerson() {
        XCTAssertEqual(AppDiagText.duration(0.25), "250 ms")
        XCTAssertEqual(AppDiagText.duration(3.44), "3.4 s")
        XCTAssertEqual(AppDiagText.duration(47.2), "47 s")
        XCTAssertEqual(AppDiagText.duration(754), "12m 34s")
        XCTAssertEqual(AppDiagText.duration(7980), "2h 13m")
        XCTAssertEqual(AppDiagText.duration(273_600), "3d 4h")
        XCTAssertEqual(AppDiagText.megabytes(851_443_712), "812 MB")
        XCTAssertEqual(AppDiagText.megabytes(2_684_354_560), "2.5 GB")
        XCTAssertEqual(AppDiagText.frame(2, image: "SwiftUICore", offset: 0x1a2b, symbol: "AG::Graph::update", delta: 40), "2 SwiftUICore +0x1a2b AG::Graph::update + 40")
    }

    func testMetricKitStackFollowsTheAttributedThread() {
        let json: String = """
        {"callStackPerThread":true,"callStacks":[
          {"threadAttributed":false,"callStackRootFrames":[{"binaryName":"libsystem_kernel.dylib","offsetIntoBinaryTextSegment":100,"address":1}]},
          {"threadAttributed":true,"callStackRootFrames":[{"binaryName":"libswiftCore.dylib","offsetIntoBinaryTextSegment":4096,"address":2,"subFrames":[{"binaryName":"Crew","offsetIntoBinaryTextSegment":255,"address":3,"subFrames":[{"binaryName":"UIKitCore","offsetIntoBinaryTextSegment":16,"address":4}]}]}]}
        ]}
        """
        XCTAssertEqual(MetricStack.frames(json: Data(json.utf8)), ["0 libswiftCore.dylib +0x1000", "1 Crew +0xff", "2 UIKitCore +0x10"])
        XCTAssertEqual(MetricStack.frames(json: Data(json.utf8), limit: 2).count, 2)
        XCTAssertEqual(MetricStack.frames(json: Data("{}".utf8)), [])
    }

    private func fitting(zoom: Double = 1.15) -> WindowGeometry {
        let window: CGSize = CGSize(width: 1610, height: 1065)
        return WindowGeometry(
            zoom: zoom,
            window: window,
            safeTop: 36,
            rootFrame: CGRect(origin: .zero, size: window),
            rootBounds: CGSize(width: window.width / zoom, height: window.height / zoom),
            rootScale: zoom,
            screen: CGSize(width: 1909, height: 1242),
            screenScale: 2,
            state: "active",
            nsFrame: CGRect(x: 100, y: 60, width: 1239.7, height: 820.05),
            nsContent: CGSize(width: 1239.7, height: 820.05),
            nsScreen: CGRect(x: 0, y: 0, width: 1470, height: 956),
            nsVisible: CGRect(x: 0, y: 0, width: 1470, height: 923),
            nsBacking: 2
        )
    }

    func testAWindowThatFitsHasNoProblems() {
        let geometry: WindowGeometry = fitting()
        XCTAssertEqual(geometry.problems, [])
        XCTAssertEqual(geometry.line, "zoom 1.15 · ui 1610x1065 · root 0,0 1610x1065 bounds 1400x926.09 ×1.15 · safe-top 36 · ns 100,60 1239.7x820.05 · content 1239.7x820.05 · ratio 0.770/0.770 · screen 0,0 1470x956@2 · visible 0,0 1470x923 · active")
    }

    func testARootViewLeftAtTheWindowsFullSizeIsAProblem() {
        var geometry: WindowGeometry = fitting()
        geometry.rootBounds = geometry.window
        geometry.rootFrame = CGRect(x: -120.75, y: -79.88, width: 1851.5, height: 1224.75)
        XCTAssertEqual(geometry.problems.count, 2)
        XCTAssertTrue(geometry.problems[0].hasPrefix("root frame -120.75,-79.88 1851.5x1224.75 is not the window 1610x1065"))
        XCTAssertTrue(geometry.problems[1].hasPrefix("root bounds 1610x1065 × zoom"))
    }

    func testUIKitOutOfStepWithAppKitIsAProblem() {
        var geometry: WindowGeometry = fitting()
        geometry.nsContent = CGSize(width: 1000, height: 820.05)
        XCTAssertEqual(geometry.problems.count, 1)
        XCTAssertTrue(geometry.problems[0].hasPrefix("UIKit window 1610x1065 out of step with the AppKit window 1000x820.05 (ratio 0.621/0.770"))
    }

    func testAWindowLargerThanTheScreenIsAProblemUnlessFullScreen() {
        var geometry: WindowGeometry = fitting()
        geometry.nsFrame = CGRect(x: 0, y: 0, width: 1600, height: 1000)
        geometry.nsContent = CGSize(width: 1239.7, height: 820.05)
        XCTAssertEqual(geometry.problems, ["window 1600x1000 larger than the screen's visible 1470x923"])
        geometry.fullScreen = true
        XCTAssertEqual(geometry.problems, [])
        geometry.fullScreen = false
        geometry.nsFrame = CGRect(x: 400, y: 200, width: 1239.7, height: 820.05)
        XCTAssertEqual(geometry.problems, ["window 400,200 1239.7x820.05 partly off the screen's visible 0,0 1470x923"])
    }

    func testRootContentLaidOutAtTheWindowsSizeIsAProblem() {
        var geometry: WindowGeometry = fitting()
        geometry.inside = CGRect(x: 0, y: 0, width: 1400, height: 926.09)
        XCTAssertEqual(geometry.problems, [])
        XCTAssertTrue(geometry.line.contains(" · inside 0,0 1400x926.09 · "))
        geometry.inside = CGRect(x: 0, y: 0, width: 1610, height: 1065)
        XCTAssertEqual(geometry.problems, ["the root's content 0,0 1610x1065 is past the root bounds 1400x926.09 (right by 210, bottom by 138.91)"])
    }

    func testTheDedupKeyIgnoresWhereTheWindowIs() {
        var moved: WindowGeometry = fitting()
        moved.nsFrame = CGRect(x: 10, y: 20, width: 1239.7, height: 820.05)
        XCTAssertEqual(moved.key, fitting().key)
        XCTAssertNotEqual(moved.line, fitting().line)
    }
    private func pane() -> ChatPaneGeometry {
        ChatPaneGeometry(
            zoom: 1.15,
            root: CGSize(width: 1660.87, height: 1042.61),
            parts: [
                ChatPaneGeometry.Part(name: "chat", frame: CGRect(x: 287, y: 0, width: 1373.87, height: 1042.61)),
                ChatPaneGeometry.Part(name: "composer", frame: CGRect(x: 287, y: 970, width: 1373.87, height: 72.61)),
            ],
            listContent: 1373.87,
            listWidth: 1373.87,
            chain: [ChatPaneGeometry.Part(name: "UIView", frame: CGRect(x: 287, y: 0, width: 1373.87, height: 1042.61))]
        )
    }

    func testAChatPaneInsideTheRootHasNoProblems() {
        XCTAssertEqual(pane().problems, [])
        XCTAssertEqual(pane().line, "zoom 1.15 · root 1660.87x1042.61 · chat 287,0 1373.87x1042.61 · composer 287,970 1373.87x72.61 · list content 1373.87 in 1373.87")
    }

    func testAChatPanePastTheRootSaysWhichEdgeAndWhatAboveItOverflows() {
        var geometry: ChatPaneGeometry = pane()
        geometry.parts[0].frame = CGRect(x: 287, y: 0, width: 1623.87, height: 1042.61)
        geometry.parts[1].frame = CGRect(x: 287, y: 970, width: 1623.87, height: 80)
        geometry.chain = [
            ChatPaneGeometry.Part(name: "UIView", frame: CGRect(x: 287, y: 0, width: 1623.87, height: 1042.61)),
            ChatPaneGeometry.Part(name: "UILayoutContainerView", frame: CGRect(x: 0, y: 0, width: 1660.87, height: 1042.61)),
        ]
        XCTAssertEqual(geometry.problems, [
            "chat 287,0 1623.87x1042.61 is past the root 1660.87x1042.61 (right by 250)",
            "composer 287,970 1623.87x80 is past the root 1660.87x1042.61 (right by 250, bottom by 7.39)",
            "past the root above the chat: UIView 287,0 1623.87x1042.61",
        ])
    }

    func testAListWhoseContentIsWiderThanItIsAProblem() {
        var geometry: ChatPaneGeometry = pane()
        geometry.listContent = 1600
        XCTAssertEqual(geometry.problems, ["the list's content is 1600 wide, wider than the list's 1373.87"])
        geometry.listContent = 1374.5
        XCTAssertEqual(geometry.problems, [])
    }
}
