import XCTest
@testable import CrewKit

final class PageColumnTests: XCTestCase {
    let sheet = PageColumn.Page(box: CGRect(x: 0, y: 0, width: 595, height: 842))

    func column(_ pages: [PageColumn.Page], area: CGSize) -> PageColumn {
        PageColumn(pages: pages, above: 4.75, below: 4.75, area: area)
    }

    func check(_ spot: PageColumn.Spot?, _ page: Int, _ x: CGFloat, _ y: CGFloat, line: UInt = #line) {
        XCTAssertEqual(spot?.page, page, line: line)
        XCTAssertEqual(spot?.point.x ?? -1, x, accuracy: 0.01, line: line)
        XCTAssertEqual(spot?.point.y ?? -1, y, accuracy: 0.01, line: line)
    }

    func testAPointFallsOnItsPageMeasuredFromTheBottom() {
        let two = column([sheet, sheet], area: CGSize(width: 603, height: 1703))
        check(two.spot(at: CGPoint(x: 60, y: 220.75)), 0, 56, 626)
        check(two.spot(at: CGPoint(x: 60, y: 851.5 + 4.75 + 62)), 1, 56, 780)
    }

    func testBetweenAndBesideThePagesTheNearestOneCounts() {
        let two = column([sheet, sheet], area: CGSize(width: 603, height: 1703))
        check(two.spot(at: CGPoint(x: -20, y: 849)), 0, 0, 0)
        check(two.spot(at: CGPoint(x: 700, y: 853)), 1, 595, 842)
        check(two.spot(at: CGPoint(x: 10, y: -50)), 0, 6, 842)
        check(two.spot(at: CGPoint(x: 10, y: 9000)), 1, 6, 0)
        XCTAssertNil(column([], area: CGSize(width: 100, height: 100)).spot(at: .zero))
    }

    func testAScaledColumnGivesTheSamePoint() {
        let two = column([sheet, sheet], area: CGSize(width: 1206, height: 3406))
        check(two.spot(at: CGPoint(x: 120, y: 441.5)), 0, 56, 626)
    }

    func testANarrowerPageIsCenteredAndItsBoxMayStartAnywhere() {
        let small = PageColumn.Page(box: CGRect(x: 10, y: 20, width: 300, height: 400))
        let both = column([sheet, small], area: CGSize(width: 603, height: 1261))
        check(both.spot(at: CGPoint(x: 151.5 + 30, y: 851.5 + 4.75 + 50)), 1, 40, 370)
    }

    func testTurnedPages() {
        func spot(_ rotation: Int) -> PageColumn.Spot? {
            let turned = rotation % 180 != 0
            let page = PageColumn.Page(box: CGRect(x: 0, y: 0, width: 200, height: 300), rotation: rotation)
            return PageColumn(pages: [page], above: 0, below: 0, area: turned ? CGSize(width: 300, height: 200) : CGSize(width: 200, height: 300)).spot(at: CGPoint(x: 10, y: 20))
        }
        check(spot(0), 0, 10, 280)
        check(spot(90), 0, 20, 10)
        check(spot(180), 0, 190, 20)
        check(spot(270), 0, 180, 290)
        check(spot(-90), 0, 180, 290)
    }
}
