import XCTest

final class ReplyGestureTests: CrewUITestCase {
    func testDoubleTapOnAndBesideAMessageAndASwipeStartAReply() throws {
        openChat("Claude Workers")
        let cancel: XCUIElement = app.buttons["Cancel reply"]

        let report: XCUIElement = message("Собрал Mac-версию")
        reveal(report)
        report.tap()
        XCTAssertFalse(cancel.waitForExistence(timeout: 1.5), "a single tap on a message started a reply")

        reveal(report)
        report.doubleTap()
        XCTAssertTrue(cancel.waitForExistence(timeout: 4), "a double tap on the message did not start a reply")
        XCTAssertTrue(app.staticTexts["Reply to Claude Workers"].exists)
        attach("double-tap-on-message")
        clear(cancel)

        let short: XCUIElement = message("План релиза")
        reveal(short, below: true)
        short.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).doubleTap()
        XCTAssertTrue(cancel.waitForExistence(timeout: 4), "a double tap beside the bubble did not start a reply")
        attach("double-tap-beside")
        clear(cancel)

        reveal(short)
        short.swipeLeft()
        XCTAssertTrue(cancel.waitForExistence(timeout: 4), "a swipe left on the message did not start a reply")
        attach("swipe-left")
        clear(cancel)

        let mine: XCUIElement = message("Ок, а адрес сервера")
        reveal(mine)
        mine.doubleTap()
        XCTAssertTrue(app.staticTexts["Reply to yourself"].waitForExistence(timeout: 4), "a double tap on his own message did not start a reply")
        attach("double-tap-own")
        clear(cancel)
    }

    private func reveal(_ element: XCUIElement, below: Bool = false) {
        let height: CGFloat = app.windows.firstMatch.frame.height
        for attempt in 0..<30 {
            if element.exists && element.isHittable {
                let mid: CGFloat = element.frame.midY
                if mid > 150 && mid < height - 220 { return }
            }
            let down: Bool = element.exists ? element.frame.midY <= height / 2 : (attempt < 12) != below
            let from: CGVector = CGVector(dx: 0.5, dy: down ? 0.35 : 0.65)
            let to: CGVector = CGVector(dx: 0.5, dy: down ? 0.6 : 0.4)
            app.coordinate(withNormalizedOffset: from).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: to))
        }
        XCTAssertTrue(element.isHittable, "\(element) is not on the screen")
    }

    private func clear(_ cancel: XCUIElement) {
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 4), "the reply bar did not close")
        if app.keyboards.firstMatch.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85)))
        }
    }
}
