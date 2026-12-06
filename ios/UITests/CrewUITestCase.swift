import XCTest

class CrewUITestCase: XCTestCase {
    var app: XCUIApplication = XCUIApplication()
    let springboard: XCUIApplication = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUpWithError() throws {
        continueAfterFailure = false
        let socket: String = ProcessInfo.processInfo.environment["CREW_SOCKET"] ?? "ws://127.0.0.1:4831/ws"
        app = XCUIApplication()
        app.launchArguments = ["-crew.serverURL", socket]
        app.launch()
        dismissAlerts()
    }

    func openChat(_ name: String) {
        let row: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "no chat row for \(name)")
        dismissAlerts()
        row.tap()
    }

    func message(_ prefix: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    func dismissAlerts() {
        for _ in 0..<3 {
            let alert: XCUIElement = springboard.alerts.firstMatch
            guard alert.waitForExistence(timeout: 2) else { return }
            for title in ["Allow", "Don’t Allow", "OK"] where alert.buttons[title].exists {
                alert.buttons[title].tap()
                break
            }
        }
    }

    func attach(_ name: String) {
        let shot: XCTAttachment = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
