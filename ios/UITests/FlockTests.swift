import XCTest

final class FlockTests: CrewUITestCase {
    func testFlockShowsTheTreeAndOpensAThreadInT3() throws {
        openFlock()
        attach("flock-light")
        XCTAssertTrue(node("Measure the T3 queries").exists || scrollTo(node("Measure the T3 queries")), "no nested sub-agent of a delegated task in the Flock")
        attach("flock-light-scrolled")
        scrollTo(node("Миграция отчётов"), up: true)

        let migration: XCUIElement = node("Миграция отчётов")
        migration.press(forDuration: 1.2)
        let menuItem: XCUIElement = app.buttons["Open in T3"]
        XCTAssertTrue(menuItem.waitForExistence(timeout: 5), "no Open in T3 in the long press menu")
        attach("flock-light-menu")
        app.buttons["Copy Link"].firstMatch.tap()

        app.terminate()
        app.launchArguments += ["-crew.theme", "dark"]
        app.launch()
        dismissAlerts()
        openFlock()
        attach("flock-dark")
        scrollTo(node("Hotfix 2.4.2"))
        attach("flock-dark-scrolled")

        scrollTo(node("Миграция отчётов"), up: true)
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

    @discardableResult
    private func scrollTo(_ element: XCUIElement, up: Bool = false) -> Bool {
        for _ in 0..<8 {
            if element.exists && element.isHittable { return true }
            if up { app.swipeDown() } else { app.swipeUp() }
        }
        return element.exists && element.isHittable
    }
}
