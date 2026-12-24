import XCTest
@testable import CrewKit

final class ChatScrollTests: XCTestCase {
    func testTheUnreadLineMovingToANewMessageLeavesTheListWhereItIs() {
        var screen: Screen = Screen()
        let read: [(String, Double)] = (1...20).map { ("m\($0)", 90) }
        let unread: [(String, Double)] = (21...25).map { ("m\($0)", 400) }
        let line: String = UnreadDivider.itemId(21)
        screen.scroll.resize(height: 885, top: 60, bottom: 60)
        screen.put(read + [(line, 45)] + unread)
        screen.scroll.open(at: line)
        screen.settle()
        XCTAssertEqual(screen.y(line) ?? 0, 60, accuracy: 0.01)
        XCTAssertEqual(screen.y("m21") ?? 0, 105, accuracy: 0.01)

        screen.change(read + unread + [(UnreadDivider.itemId(26), 45), ("m26", 400)])
        screen.wait()
        XCTAssertEqual(screen.y("m21") ?? 0, 105, accuracy: 0.01)
        XCTAssertFalse(screen.scroll.following)
    }

    private struct Screen {
        var scroll: ChatScroll = ChatScroll()
        var ids: [String] = []
        var real: [String: Double] = [:]
        var measured: Int = 0

        mutating func settle(from sight: [ChatScroll.Place] = [], margin: Double = 300, spare: Int = 1) {
            let ids: [String] = ids
            let real: [String: Double] = real
            var count: Int = 0
            scroll.settle(margin: margin, spare: spare, from: sight) { (index: Int) -> Double in
                count += 1
                return real[ids[index]] ?? 0
            }
            measured += count
        }

        mutating func put(_ rows: [(String, Double)], holding sight: [ChatScroll.Place] = [], anchored: Bool = false) {
            ids = rows.map(\.0)
            for (id, height) in rows { real[id] = height }
            scroll.replace(rows.map { ChatScroll.Row(id: $0.0, estimate: 60) }, holding: sight, anchored: anchored)
        }

        mutating func page(_ rows: [(String, Double)]) {
            let old: Set<String> = Set(ids)
            let sight: [ChatScroll.Place] = scroll.sight.filter { (place: ChatScroll.Place) -> Bool in
                if case .row(let id, _) = place { return id.hasPrefix("m") && old.contains(id) }
                return false
            }
            put(rows, holding: sight, anchored: true)
            settle(from: sight)
        }

        mutating func change(_ rows: [(String, Double)], mine: Bool = false) {
            let sight: [ChatScroll.Place] = scroll.sight
            let follow: Bool = mine || scroll.following
            put(rows, holding: sight)
            if follow { scroll.follow() }
            settle(from: sight)
        }

        var rows: [(String, Double)] { ids.map { ($0, real[$0] ?? 0) } }

        mutating func wait(_ seconds: Double = 1.2) {
            var left: Double = seconds
            while left > 0 {
                scroll.tick(1.0 / 60)
                settle()
                left -= 1.0 / 60
            }
        }

        mutating func pull(_ points: Double) {
            let next: Double = min(max(scroll.offset + points, scroll.topOffset), scroll.bottomOffset)
            scroll.scrolled(to: next)
            settle()
        }

        func y(_ id: String) -> Double? {
            guard let index = scroll.index(of: id) else { return nil }
            return scroll.rowTop(index) - scroll.offset
        }

        var inView: [String] { ids.filter { scroll.isInView($0) } }

        var gap: Double { scroll.bottomOffset - scroll.offset }

        var filled: Double {
            let from: Double = scroll.offset + scroll.top
            let to: Double = from + scroll.visibleHeight
            return min(to, scroll.contentHeight) - max(from, 0)
        }

        func check(_ note: String, file: StaticString = #filePath, line: UInt = #line) {
            guard !ids.isEmpty, scroll.height > 0 else { return }
            let from: Double = scroll.offset + scroll.top
            let to: Double = from + scroll.visibleHeight
            for id in inView {
                XCTAssertTrue(scroll.isKnown(scroll.index(of: id)!), "\(note): \(id) is in view and not measured", file: file, line: line)
            }
            var covered: Double = 0
            for id in inView {
                let index: Int = scroll.index(of: id)!
                covered += min(to, scroll.rowTop(index) + scroll.rowHeight(index)) - max(from, scroll.rowTop(index))
            }
            let wanted: Double = min(scroll.visibleHeight, scroll.contentHeight) - ChatScroll.topSpace - ChatScroll.bottomSpace
            XCTAssertGreaterThanOrEqual(filled, min(scroll.visibleHeight / 2, scroll.contentHeight) - 1, "\(note): mostly empty", file: file, line: line)
            if !scroll.sliding {
                XCTAssertGreaterThanOrEqual(covered, wanted - 1, "\(note): \(covered) of \(wanted) points filled", file: file, line: line)
                XCTAssertGreaterThanOrEqual(scroll.offset, scroll.topOffset - 0.001, note, file: file, line: line)
                XCTAssertLessThanOrEqual(scroll.offset, scroll.bottomOffset + 0.001, note, file: file, line: line)
            }
        }
    }

    private func uneven(_ count: Int, from start: Int = 0) -> [(String, Double)] {
        let heights: [Double] = [38, 61, 38, 2140, 84, 38, 905, 38, 38, 61, 3310, 46, 122, 38, 640, 38, 38]
        return (start..<(start + count)).map { ("m\($0)", heights[($0 * 7 + $0 / 5) % heights.count]) }
    }

    private func screen(_ count: Int = 600, height: Double = 885, top: Double = 60, bottom: Double = 70) -> Screen {
        var screen: Screen = Screen()
        screen.scroll.resize(height: height, top: top, bottom: bottom)
        screen.put(uneven(count))
        screen.scroll.open(at: nil)
        screen.settle()
        return screen
    }

    func testOpensAtTheNewestMessageAndMeasuresOnlyWhatIsNear() {
        for count in 1...80 {
            let screen: Screen = screen(count)
            screen.check("\(count) rows")
            XCTAssertEqual(screen.gap, 0, accuracy: 0.001)
            XCTAssertTrue(screen.scroll.following)
            XCTAssertTrue(screen.scroll.isInView("m\(count - 1)"))
        }
        let long: Screen = screen(600)
        XCTAssertLessThan(long.measured, 40)
    }

    func testAShortChatStandsAtTheBottom() {
        var screen: Screen = Screen()
        screen.scroll.resize(height: 885, top: 60, bottom: 70)
        screen.put([("a", 40), ("b", 50)])
        screen.scroll.open(at: nil)
        screen.settle()
        XCTAssertEqual(screen.y("b")! + 50 + ChatScroll.bottomSpace, 885 - 70, accuracy: 0.001)
        XCTAssertEqual(screen.scroll.topOffset, screen.scroll.bottomOffset, accuracy: 0.001)
        screen.check("short")
    }

    func testOpensAtTheUnreadLine() {
        for line in stride(from: 3, to: 199, by: 7) {
            var screen: Screen = Screen()
            screen.scroll.resize(height: 885, top: 60, bottom: 70)
            var rows: [(String, Double)] = uneven(200)
            rows.insert(("unread", 45), at: line)
            screen.put(rows)
            screen.scroll.open(at: "unread")
            screen.settle()
            screen.check("line at \(line)")
            XCTAssertTrue(screen.scroll.isInView("unread"), "line at \(line)")
            if screen.gap > 0.001 {
                XCTAssertEqual(screen.y("unread")!, 60, accuracy: 0.001, "line at \(line)")
            } else {
                XCTAssertTrue(screen.scroll.following)
            }
        }
    }

    func testScrollingThroughUnevenHistoryMovesRowsByExactlyTheWheel() {
        var screen: Screen = screen()
        for step in 0..<3000 {
            let points: Double = step % 11 == 0 ? 9 : -173
            let before: [String: Double] = Dictionary(uniqueKeysWithValues: screen.inView.map { ($0, screen.y($0)!) })
            let room: Double = points < 0 ? screen.scroll.topOffset - screen.scroll.offset : screen.gap
            screen.pull(points)
            screen.check("step \(step)")
            if abs(room) > abs(points) {
                for (id, y) in before {
                    XCTAssertEqual(screen.y(id)!, y - points, accuracy: 0.001, "step \(step) row \(id)")
                }
            }
            if screen.scroll.isInView("m0") && screen.scroll.offset <= screen.scroll.topOffset + 0.001 { return }
        }
        XCTFail("never reached the first message")
    }

    func testAnArrivalAtTheBottomIsFollowedWithoutLeavingTheScreenEmpty() {
        var screen: Screen = screen(144)
        for n in 144..<400 {
            var rows: [(String, Double)] = screen.rows
            rows.append(uneven(1, from: n)[0])
            if rows.count > 300 { rows.removeFirst(rows.count - 300) }
            let last: String = screen.ids.last!
            let y: Double = screen.y(last)!
            screen.change(rows)
            XCTAssertEqual(screen.y(last)!, max(y, 885 - 70 - ChatScroll.bottomSpace - screen.real[last]! - rows.last!.1 - screen.scroll.height * ChatScroll.travel), accuracy: max(0.5, rows.last!.1), "row \(n)")
            XCTAssertFalse(screen.inView.isEmpty, "row \(n)")
            for _ in 0..<40 {
                screen.scroll.tick(1.0 / 30)
                screen.settle()
                screen.check("row \(n)")
                XCTAssertFalse(screen.inView.isEmpty, "row \(n)")
            }
            XCTAssertEqual(screen.gap, 0, accuracy: 0.001, "row \(n)")
            XCTAssertTrue(screen.scroll.isInView("m\(n)"))
        }
    }

    func testAnArrivalWhileReadingFurtherUpMovesNothing() {
        var screen: Screen = screen()
        for _ in 0..<40 { screen.pull(-400) }
        XCTAssertFalse(screen.scroll.following)
        for n in 600..<900 {
            let before: [(String, Double)] = screen.inView.map { ($0, screen.y($0)!) }
            var rows: [(String, Double)] = screen.rows
            rows.append(uneven(1, from: n)[0])
            if rows.count > 600 { rows.removeFirst(rows.count - 600) }
            screen.change(rows)
            screen.check("row \(n)")
            XCTAssertFalse(screen.scroll.sliding)
            for (id, y) in before {
                guard let now = screen.y(id) else { continue }
                XCTAssertEqual(now, y, accuracy: 0.001, "row \(n)")
            }
        }
    }

    func testASendWithAShrinkingFieldAnAnswerAndTheActivityLineMidway() {
        for count in stride(from: 20, to: 170, by: 3) {
            var screen: Screen = screen(count, bottom: 70 + 132)
            var rows: [(String, Double)] = screen.rows
            rows.append(("p1", 214))
            screen.change(rows, mine: true)
            XCTAssertFalse(screen.inView.isEmpty)
            for frame in 0..<120 {
                screen.scroll.tick(1.0 / 60)
                if frame == 1 {
                    let sight: [ChatScroll.Place] = screen.scroll.sight
                    screen.scroll.resize(height: 885, top: 60, bottom: 70)
                    screen.scroll.follow()
                    screen.settle(from: sight)
                } else if frame == 4 {
                    screen.change(screen.rows + [("typing", 46)])
                } else if frame == 7 {
                    screen.change(screen.rows.dropLast(2) + [("m900", 214), ("typing", 46)])
                } else if frame == 10 {
                    screen.change(screen.rows.dropLast() + [("m901", 1830)])
                } else {
                    screen.settle()
                }
                screen.check("\(count) rows, frame \(frame)")
                XCTAssertFalse(screen.inView.isEmpty, "\(count) rows, frame \(frame)")
            }
            XCTAssertEqual(screen.gap, 0, accuracy: 0.001)
            XCTAssertTrue(screen.scroll.isInView("m901"))
        }
    }

    func testASendFromFarUpAndTheButtonEndAtTheNewestMessage() {
        var screen: Screen = screen()
        for _ in 0..<60 { screen.pull(-700) }
        XCTAssertGreaterThan(screen.gap, 5000)
        screen.change(screen.rows + [("p1", 38)], mine: true)
        XCTAssertTrue(screen.scroll.sliding)
        XCTAssertLessThanOrEqual(abs(screen.gap), ChatScroll.travel * 885 + 0.001)
        screen.wait()
        screen.check("sent")
        XCTAssertEqual(screen.gap, 0, accuracy: 0.001)
        XCTAssertTrue(screen.scroll.isInView("p1"))
    }

    func testTheKeyboardAndAGrowingFieldKeepTheNewestMessageInView() {
        var screen: Screen = screen()
        for bottom in [400.0, 422, 444, 70, 346, 70] {
            let sight: [ChatScroll.Place] = screen.scroll.sight
            screen.scroll.resize(height: 885, top: 60, bottom: bottom)
            screen.scroll.follow(pace: ChatScroll.keyboardPace)
            screen.settle(from: sight)
            XCTAssertFalse(screen.inView.isEmpty)
            screen.wait()
            screen.check("inset \(bottom)")
            XCTAssertEqual(screen.gap, 0, accuracy: 0.001)
            XCTAssertTrue(screen.scroll.isInView("m599"))
        }
    }

    func testResizingKeepsThePlace() {
        var bottom: Screen = screen()
        var away: Screen = screen()
        for _ in 0..<30 { away.pull(-350) }
        let row: String = away.inView.first { away.y($0)! >= 60 } ?? away.inView[0]
        let y: Double = away.y(row)!
        for step in 1...60 {
            let height: Double = 885 - Double(step) * 6
            for id in bottom.ids {
                bottom.real[id] = (bottom.real[id]! * 1.01).rounded()
                away.real[id] = bottom.real[id]
            }
            bottom.scroll.forgetAll()
            bottom.scroll.resize(height: height, top: 60, bottom: 70)
            bottom.settle()
            bottom.check("bottom \(step)")
            XCTAssertEqual(bottom.gap, 0, accuracy: 0.001)
            away.scroll.forgetAll()
            away.scroll.resize(height: height, top: 60, bottom: 70)
            away.settle()
            away.check("away \(step)")
            XCTAssertEqual(away.y(row)!, y, accuracy: 0.001)
        }
    }

    func testARowThatGrowsAboveTheScreenMovesNothingAndOneInViewPushesDown() {
        var screen: Screen = screen()
        for _ in 0..<50 { screen.pull(-300) }
        let first: String = screen.inView[0]
        let above: String = screen.ids[screen.scroll.index(of: first)! - 1]
        let before: [(String, Double)] = screen.inView.map { ($0, screen.y($0)!) }
        screen.real[above]! += 260
        screen.scroll.learn(above, height: screen.real[above]!)
        screen.settle(from: screen.scroll.sight)
        for (id, y) in before { XCTAssertEqual(screen.y(id)!, y, accuracy: 0.001) }
        screen.check("above")
    }

    func testAJumpToAnOldMessagePutsItInTheMiddle() {
        var screen: Screen = screen()
        for id in ["m5", "m300", "m0", "m444", "m598"] {
            let sight: [ChatScroll.Place] = screen.scroll.sight
            let ids: [String] = screen.ids
            let real: [String: Double] = screen.real
            screen.scroll.center(id) { real[ids[$0]]! }
            screen.settle(from: sight)
            screen.wait()
            screen.check(id)
            XCTAssertTrue(screen.scroll.isInView(id), id)
        }
    }

    private func stay(_ screen: Screen, _ before: [(String, Double)], _ note: String, line: UInt = #line) {
        for (id, y) in before where id.hasPrefix("m") {
            XCTAssertEqual(screen.y(id) ?? -1, y, accuracy: 0.001, "\(note) \(id)", line: line)
        }
    }

    private func places(_ screen: Screen) -> [(String, Double)] {
        screen.inView.map { ($0, screen.y($0)!) }
    }

    func testAPageOfOlderOrNewerMessagesMovesNothingEvenUnderAMovingDayLine() {
        for start in stride(from: 0, to: 40, by: 1) {
            var screen: Screen = Screen()
            screen.scroll.resize(height: 885, top: 106, bottom: 70)
            let found: [(String, Double)] = uneven(60, from: 500)
            let live: [(String, Double)] = uneven(200, from: 2000)
            screen.put(live)
            screen.scroll.open(at: nil)
            screen.settle()
            screen.put([("older", 48), ("day", 40)] + found + [("newer", 48)] + live)
            let real: [String: Double] = screen.real
            screen.scroll.learn("m\(500 + start)", height: real["m\(500 + start)"]!)
            screen.scroll.reveal("m\(500 + start)", 4...22)
            screen.settle()
            screen.check("found \(start)")
            XCTAssertTrue(screen.scroll.isInView("m\(500 + start)"))
            XCTAssertFalse(screen.scroll.sliding)
            for _ in 0..<(start % 9) { screen.pull(-160) }
            var before: [(String, Double)] = places(screen)
            screen.page([("older", 48), ("day", 40)] + uneven(60, from: 440) + found + [("newer", 48)] + live)
            stay(screen, before, "older page \(start)")
            screen.check("older page \(start)")
            before = places(screen)
            screen.page([("day", 40)] + uneven(60, from: 440) + found + uneven(60, from: 560) + [("newer", 48)] + live)
            stay(screen, before, "newer page \(start)")
            XCTAssertFalse(screen.scroll.sliding)
            screen.wait()
            stay(screen, before, "newer page, later \(start)")
            screen.check("newer page \(start)")
        }
    }

    func testAFoundPlaceStandsStillWhateverArrivesEvenAtTheVeryBottom() {
        for up in [0.0, 30, 70, 200, 2000] {
            var screen: Screen = screen(200)
            if up > 0 { screen.pull(-up) }
            screen.scroll.hold()
            screen.settle()
            XCTAssertEqual(screen.scroll.atBottom, up <= ChatScroll.slack, "\(up) up")
            let before: [(String, Double)] = places(screen)
            screen.change(screen.rows + [("typing", 46)])
            stay(screen, before, "typing, \(up) up")
            screen.change(screen.rows.dropLast() + [])
            stay(screen, before, "typing gone, \(up) up")
            for n in 900..<910 {
                screen.change(screen.rows + uneven(1, from: n))
                screen.wait(0.3)
                stay(screen, before, "arrival \(n), \(up) up")
            }
            XCTAssertFalse(screen.scroll.atBottom)
            screen.change(screen.rows + [("p1", 60)], mine: true)
            screen.wait()
            XCTAssertEqual(screen.gap, 0, accuracy: 0.001)
            XCTAssertFalse(screen.scroll.holding)
            screen.change(screen.rows + [("m950", 60)])
            screen.wait()
            XCTAssertEqual(screen.gap, 0, accuracy: 0.001, "follows again after his own message")
        }
    }

    func testReleasingAtTheBottomFollowsAgain() {
        var screen: Screen = screen(200)
        screen.scroll.hold()
        screen.settle()
        XCTAssertFalse(screen.scroll.following)
        screen.scroll.release()
        screen.settle()
        XCTAssertTrue(screen.scroll.following)
        screen.change(screen.rows + [("m950", 60)])
        screen.wait()
        XCTAssertEqual(screen.gap, 0, accuracy: 0.001)
    }

    func testAPartOfATallRowIsBroughtToTheMiddleAndKnownToBeInView() {
        var screen: Screen = screen(200)
        let id: String = screen.ids.last { screen.real[$0]! > 3000 }!
        for part in [10.0...30, 1500...1520, 3280...3300, 200...2000] {
            screen.scroll.learn(id, height: screen.real[id]!)
            screen.scroll.reveal(id, part)
            screen.settle()
            screen.check("\(part)")
            XCTAssertTrue(screen.scroll.shows(id, part, margin: 24) || part.upperBound - part.lowerBound > screen.scroll.visibleHeight, "\(part)")
            XCTAssertGreaterThanOrEqual(screen.y(id)! + part.lowerBound, 60 - 0.001, "\(part) starts in view")
        }
        XCTAssertFalse(screen.scroll.shows(id, 3280...3300, margin: 24))
    }

    func testAPullPastTheEndIsLeftToTheSystem() {
        var screen: Screen = screen()
        screen.scroll.scrolled(to: screen.scroll.bottomOffset + 90)
        screen.settle()
        XCTAssertEqual(screen.gap, -90, accuracy: 0.001)
        screen.settle()
        XCTAssertEqual(screen.gap, -90, accuracy: 0.001)
        screen.scroll.scrolled(to: screen.scroll.bottomOffset + 20)
        screen.settle()
        XCTAssertEqual(screen.gap, -20, accuracy: 0.001)
        XCTAssertTrue(screen.scroll.following)
    }

    func testAChatThatShrinksNeverLeavesAnEmptyScreen() {
        var screen: Screen = screen()
        for _ in 0..<30 { screen.pull(-500) }
        screen.change(Array(screen.rows.prefix(3)))
        screen.wait()
        screen.check("three left")
        XCTAssertFalse(screen.inView.isEmpty)
        screen.change([])
        XCTAssertEqual(screen.scroll.count, 0)
        screen.change([("only", 50)])
        screen.wait()
        XCTAssertEqual(screen.inView, ["only"])
    }

    func testAnythingInAnyOrderKeepsTheScreenFilled() {
        var seed: UInt64 = 20_261_221
        func next(_ limit: Int) -> Int {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int((seed >> 33) % UInt64(limit))
        }
        for round in 0..<16 {
            var screen: Screen = screen(1 + next(200))
            var made: Int = 1000
            for step in 0..<700 {
                let sight: [ChatScroll.Place] = screen.scroll.sight
                switch next(15) {
                case 0, 1, 2:
                    screen.pull(Double(next(1800)) - 900)
                case 3, 4:
                    made += 1
                    var rows: [(String, Double)] = screen.rows
                    rows.append(("m\(made)", Double(20 + next(next(6) == 0 ? 4000 : 200))))
                    if rows.count > 600 { rows.removeFirst() }
                    screen.change(rows, mine: next(4) == 0)
                case 5:
                    screen.scroll.resize(height: Double(520 + next(600)), top: 60, bottom: Double(60 + next(200)))
                    screen.settle()
                case 6:
                    screen.scroll.resize(height: screen.scroll.height, top: 60, bottom: Double(60 + next(300)))
                    if screen.scroll.following { screen.scroll.follow(pace: ChatScroll.keyboardPace) }
                    screen.settle(from: sight)
                case 7:
                    let id: String = screen.ids[next(screen.ids.count)]
                    screen.real[id] = Double(20 + next(900))
                    screen.scroll.forget(id)
                    screen.settle(from: sight)
                case 8:
                    screen.scroll.follow()
                    screen.settle(from: sight)
                case 9:
                    screen.scroll.open(at: next(2) == 0 ? nil : screen.ids[next(screen.ids.count)])
                    screen.settle()
                case 10:
                    let id: String = screen.ids[next(screen.ids.count)]
                    screen.scroll.learn(id, height: screen.real[id]!)
                    let low: Double = Double(next(Int(screen.real[id]!)))
                    screen.scroll.reveal(id, low...(low + 20))
                    screen.settle(from: next(2) == 0 ? sight : [])
                case 11:
                    if next(2) == 0 { screen.scroll.hold() } else { screen.scroll.release() }
                    screen.settle()
                case 12:
                    made += 40
                    let at: Int = next(screen.ids.count + 1)
                    let sliding: Bool = screen.scroll.sliding
                    let following: Bool = screen.scroll.following
                    let before: [(String, Double)] = places(screen)
                    var rows: [(String, Double)] = screen.rows
                    rows.insert(contentsOf: uneven(next(40), from: made).map { ("m\($0.0)-\(made)", $0.1) }, at: at)
                    let first: Int? = before.first.flatMap { (id: String, _: Double) -> Int? in screen.ids.firstIndex(of: id) }
                    screen.page(rows)
                    if !sliding, !following, let first, at <= first {
                        stay(screen, before, "round \(round) step \(step): page above")
                    }
                default:
                    screen.wait(Double(next(20)) / 60)
                }
                screen.check("round \(round) step \(step)")
                XCTAssertFalse(screen.inView.isEmpty, "round \(round) step \(step): offset \(screen.scroll.offset) of \(screen.scroll.bottomOffset), slide \(screen.scroll.slide), content \(screen.scroll.contentHeight), rows \(screen.scroll.count), visible \(screen.scroll.visibleHeight), filled \(screen.filled)")
            }
            screen.scroll.follow()
            screen.settle()
            screen.wait()
            XCTAssertEqual(screen.gap, 0, accuracy: 0.001, "round \(round)")
        }
    }
}
