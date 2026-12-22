import XCTest
import UIKit

final class DocumentTests: CrewUITestCase {
    func testLongPressSelectsAndCopiesInMarkdownAndTextFiles() {
        openChat("Claude Workers")
        openLink("~/crew-snapshot/release-plan.md")
        let page: XCUIElement = message("План релиза")
        XCTAssertTrue(page.waitForExistence(timeout: 15), "release-plan.md did not open")
        sleep(1)
        attach("document-markdown")
        copyByLongPress(on: page, at: CGVector(dx: 0.1, dy: 0.165), "document-markdown")

        let link: XCUIElement = message("Лог сервера")
        for _ in 0..<4 where !link.isHittable {
            app.swipeUp()
        }
        attach("document-markdown-end")
        XCTAssertTrue(link.isHittable, "the end of release-plan.md is not on the screen")
        link.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.12)).withOffset(CGVector(dx: 150, dy: 0)).tap()
        let log: XCUIElement = message("2026-12-04 14:00:00")
        XCTAssertTrue(log.waitForExistence(timeout: 15), "a tap on the server.log link did not open it")
        sleep(1)
        attach("document-text")
        let line: CGFloat = log.frame.height / 40
        let top: CGFloat = log.frame.minY
        copyByLongPress(on: log, at: CGVector(dx: 0, dy: 3.5 / 40), offset: 120, "document-text")
        app.swipeUp()
        sleep(1)
        attach("document-text-scrolled")
        XCTAssertLessThan(log.exists ? log.frame.minY : -1, top - line * 5, "server.log does not scroll")
    }

    private func copyByLongPress(on element: XCUIElement, at point: CGVector, offset: CGFloat = 0, _ name: String) {
        UIPasteboard.general.items = []
        let spot: XCUICoordinate = element.coordinate(withNormalizedOffset: point).withOffset(CGVector(dx: offset, dy: 0))
        spot.press(forDuration: 0.9)
        let copy: XCUIElement = control("Copy")
        let shown: Bool = copy.waitForExistence(timeout: 5)
        attach(name + "-selected")
        XCTAssertTrue(shown, "no Copy after a long press in \(name)")
        guard shown else { return }
        copy.tap()
        let end: Date = Date().addingTimeInterval(5)
        while !UIPasteboard.general.hasStrings && Date() < end {
            usleep(200_000)
        }
        XCTAssertTrue(UIPasteboard.general.hasStrings, "Copy put no text on the pasteboard in \(name)")
        spot.press(forDuration: 0.6, thenDragTo: spot.withOffset(CGVector(dx: 90, dy: 60)))
        sleep(1)
        attach(name + "-dragged")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
        sleep(1)
    }

    private func control(_ title: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)", title, XCUIElement.ElementType.menuItem.rawValue, XCUIElement.ElementType.button.rawValue)).firstMatch
    }

    private func openLink(_ path: String) {
        let link: XCUIElement = app.links.matching(NSPredicate(format: "label BEGINSWITH %@", path)).firstMatch
        XCTAssertTrue(app.buttons["Attach"].waitForExistence(timeout: 30), "the chat did not open")
        let row: XCUIElement = message(path)
        for _ in 0..<14 where !(link.exists && link.isHittable) && !(row.exists && row.isHittable) {
            app.swipeDown(velocity: .slow)
            usleep(600_000)
        }
        let target: XCUIElement = link.exists ? link : row
        XCTAssertTrue(target.isHittable, "no message with \(path) on the screen")
        target.tap()
    }
}
