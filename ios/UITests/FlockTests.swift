import XCTest

final class FlockTests: CrewUITestCase {
    func testFlockIsABoardToMoveZoomAndOpenThreadsFrom() throws {
        openFlock()
        attach("flock-light")
        for title in ["Measure the T3 queries", "Research T3 child threads", "RVN orchestrator", "Hotfix 2.4.2"] {
            XCTAssertTrue(node(title).exists, "no \(title) on the board")
        }

        let opened: Int = zoomLevel()
        app.buttons["flock.zoomIn"].tap()
        sleep(1)
        XCTAssertGreaterThan(zoomLevel(), opened, "the zoom button did not zoom in")
        app.buttons["flock.fit"].tap()
        sleep(1)

        let board: XCUIElement = app.descendants(matching: .any)["flock.board"]
        board.pinch(withScale: 2.4, velocity: 2)
        sleep(1)
        let pinched: Int = zoomLevel()
        XCTAssertGreaterThan(Double(pinched), Double(opened) * 1.5, "pinching did not zoom the board")
        attach("flock-light-zoomed")

        let found: XCUIElement = try XCTUnwrap(visibleNode(), "no node on the screen after zooming")
        let mover: XCUIElement = app.buttons[found.identifier]
        let before: CGRect = mover.frame
        let rightward: Bool = before.midX < app.windows.firstMatch.frame.width / 2
        let from: CGVector = CGVector(dx: rightward ? 0.3 : 0.7, dy: 0.62)
        let to: CGVector = CGVector(dx: rightward ? 0.55 : 0.45, dy: 0.55)
        app.coordinate(withNormalizedOffset: from).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: to), withVelocity: .slow, thenHoldForDuration: 0.4)
        sleep(2)
        XCTAssertTrue(mover.exists, "the node left the screen after a short drag")
        let shift: CGFloat = mover.frame.midX - before.midX
        XCTAssertGreaterThan(rightward ? shift : -shift, 40, "dragging did not move the board")
        attach("flock-light-moved")

        app.buttons["flock.fit"].tap()
        sleep(1)
        XCTAssertLessThanOrEqual(zoomLevel(), opened + 1, "Show Everything did not zoom back out")
        let migration: XCUIElement = node("Миграция отчётов")
        XCTAssertTrue(migration.waitForExistence(timeout: 5), "no Миграция отчётов after Show Everything")
        migration.press(forDuration: 1.2)
        let menuItem: XCUIElement = app.buttons["Open in T3"]
        XCTAssertTrue(menuItem.waitForExistence(timeout: 5), "no Open in T3 in the long press menu")
        attach("flock-light-menu")
        app.buttons["Copy Link"].firstMatch.tap()

        app.buttons["flock.legend"].tap()
        sleep(1)
        attach("flock-light-legend")

        app.terminate()
        app.launchArguments += ["-crew.theme", "dark"]
        app.launch()
        dismissAlerts()
        openFlock()
        attach("flock-dark")
        app.buttons["flock.zoomIn"].tap()
        app.buttons["flock.zoomIn"].tap()
        sleep(2)
        attach("flock-dark-zoomed")
        app.buttons["flock.fit"].tap()
        sleep(1)

        node("Миграция отчётов").tap()
        let safari: XCUIApplication = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20), "tapping a thread did not open its link")
    }

    private func openFlock() {
        let open: XCUIElement = app.buttons["flock.open"]
        XCTAssertTrue(open.waitForExistence(timeout: 30), "no Flock button on the agent list")
        dismissAlerts()
        open.tap()
        XCTAssertTrue(app.descendants(matching: .any)["flock.summary"].waitForExistence(timeout: 20), "the Flock did not open")
        XCTAssertTrue(node("Миграция отчётов").waitForExistence(timeout: 20), "no seeded sub-agent in the Flock")
        sleep(2)
    }

    private func node(_ prefix: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    private func zoomLevel() -> Int {
        let label: String = app.staticTexts["flock.zoom"].label
        return Int(label.filter(\.isNumber)) ?? 0
    }

    private func visibleNode() -> XCUIElement? {
        let window: CGRect = app.windows.firstMatch.frame
        let nodes: [XCUIElement] = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "flock.node.")).allElementsBoundByIndex
        let inside: [XCUIElement] = nodes.filter { (element: XCUIElement) in
            let frame: CGRect = element.frame
            return frame.midX > window.width * 0.05 && frame.midX < window.width * 0.95 && frame.midY > window.height * 0.25 && frame.midY < window.height * 0.8
        }
        return inside.min { (one: XCUIElement, other: XCUIElement) in
            abs(one.frame.midX - window.midX) + abs(one.frame.midY - window.midY) < abs(other.frame.midX - window.midX) + abs(other.frame.midY - window.midY)
        }
    }
}
