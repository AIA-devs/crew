import XCTest

final class ReplyGestureTests: XCTestCase {
    private var app: XCUIApplication = XCUIApplication()
    private let springboard: XCUIApplication = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUpWithError() throws {
        continueAfterFailure = false
        let socket: String = ProcessInfo.processInfo.environment["CREW_SOCKET"] ?? "ws://127.0.0.1:4831/ws"
        app = XCUIApplication()
        app.launchArguments = ["-crew.serverURL", socket]
        app.launch()
        dismissAlerts()
    }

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
        reveal(short)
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

    private func openChat(_ name: String) {
        let row: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "no chat row for \(name)")
        dismissAlerts()
        row.tap()
    }

    private func message(_ prefix: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    private func reveal(_ element: XCUIElement) {
        let height: CGFloat = app.windows.firstMatch.frame.height
        for _ in 0..<12 {
            if element.exists && element.isHittable {
                let mid: CGFloat = element.frame.midY
                if mid > 150 && mid < height - 220 { return }
            }
            let down: Bool = !element.exists || element.frame.midY <= height / 2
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

    private func dismissAlerts() {
        for _ in 0..<3 {
            let alert: XCUIElement = springboard.alerts.firstMatch
            guard alert.waitForExistence(timeout: 2) else { return }
            for title in ["Allow", "Don’t Allow", "OK"] where alert.buttons[title].exists {
                alert.buttons[title].tap()
                break
            }
        }
    }

    private func attach(_ name: String) {
        let shot: XCTAttachment = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
