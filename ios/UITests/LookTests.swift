import UIKit
import XCTest

final class LookTests: CrewUITestCase {
    func testScreensInTheLightTheme() throws {
        screens("light")
    }

    func testScreensInTheDarkTheme() throws {
        screens("dark")
    }

    private var usage: XCUIElementQuery {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "% left"))
    }

    func testTheListHeaderKeepsItsFourButtons() throws {
        XCTAssertTrue(usage.firstMatch.waitForExistence(timeout: 30), "no usage indicators in the header")
        sleep(2)
        attach("look-header")
        var edge: CGFloat = usage.allElementsBoundByIndex.map { $0.frame.maxX }.max() ?? 0
        for name in ["Flock", "Sleep mode", "Settings", "New agent"] {
            let button: XCUIElement = app.buttons[name].firstMatch
            XCTAssertTrue(button.exists && button.isHittable, "\(name) is not in the header")
            XCTAssertGreaterThanOrEqual(button.frame.minX + 1, edge, "\(name) overlaps what stands before it")
            edge = button.frame.maxX
        }
        XCTAssertLessThanOrEqual(edge, app.frame.maxX, "the header does not fit the screen")
        XCTAssertFalse(app.buttons["More"].exists, "the header hides buttons in a menu")
    }

    func testTheLaunchFromTheHomeScreen() throws {
        app.terminate()
        XCUIDevice.shared.press(.home)
        let icon: XCUIElement = springboard.icons["Crew"].firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 10), "no Crew icon on the home screen")
        if !icon.isHittable { springboard.swipeLeft() }
        sleep(1)
        screen("look-home")
        icon.tap()
        for step in 1...4 { screen("look-launch-\(step)") }
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the app did not open from its icon")
        sleep(5)
    }

    private func screens(_ mode: String) {
        continueAfterFailure = true
        app.terminate()
        app.launchArguments += ["-crew.theme", mode]
        app.launch()
        dismissAlerts()

        XCTAssertTrue(app.buttons["flock.open"].waitForExistence(timeout: 30), "no chats list")
        sleep(2)
        wakeTheScreen(mode)
        XCTAssertTrue(usage.firstMatch.waitForExistence(timeout: 30), "no usage indicators in the header")
        sleep(1)
        attach("look-\(mode)-list")

        openChat("RVN")
        XCTAssertTrue(app.buttons["Call RVN"].waitForExistence(timeout: 15), "the RVN chat did not open")
        sleep(2)
        attach("look-\(mode)-chat-question")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "RVN: details")).firstMatch.tap()
        sleep(2)
        attach("look-\(mode)-agent-page")
        app.swipeUp()
        sleep(1)
        attach("look-\(mode)-agent-page-below")
        back()
        back()

        openChat("Claude Workers")
        sleep(2)
        attach("look-\(mode)-chat")
        back()

        openChat("RECAPP")
        sleep(2)
        attach("look-\(mode)-chat-secret")
        back()

        openChat("Tasks")
        sleep(2)
        attach("look-\(mode)-tasks")
        back()

        app.buttons["Settings"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 10), "the settings did not open")
        sleep(1)
        attach("look-\(mode)-settings")
        app.buttons["Done"].tap()
        sleep(1)

        app.buttons["New agent"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout: 10), "the new agent sheet did not open")
        sleep(1)
        attach("look-\(mode)-new-agent")
        app.buttons["Cancel"].tap()
        sleep(1)

        openChat("Claude Workers")
        app.buttons["Call Claude Workers"].tap()
        let end: XCUIElement = app.buttons["End call"]
        let deadline = Date().addingTimeInterval(30)
        repeat {
            let allow = springboard.alerts.firstMatch.buttons["Allow"]
            if allow.waitForExistence(timeout: 1) {
                allow.tap()
                break
            }
            let inApp = app.alerts.firstMatch.buttons["Allow"]
            if inApp.exists {
                inApp.tap()
                break
            }
            if end.exists && end.isHittable { break }
        } while Date() < deadline
        XCTAssertTrue(end.waitForExistence(timeout: 20), "the call screen did not open")
        sleep(3)
        attach("look-\(mode)-call")
        end.tap()
        sleep(2)

        ring("heartbit", "Хотфикс готов, нужен ответ")
        let decline: XCUIElement = app.buttons["Decline call"]
        XCTAssertTrue(decline.waitForExistence(timeout: 15), "no incoming call")
        sleep(1)
        attach("look-\(mode)-incoming-call")
        decline.tap()
    }

    private func wakeTheScreen(_ mode: String) {
        guard isBlack(XCUIScreen.main.screenshot().image) else { return }
        screen("look-\(mode)-black-screen")
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        sleep(2)
    }

    private func isBlack(_ image: UIImage) -> Bool {
        guard let source = image.cgImage else { return false }
        let side: Int = 16
        var pixels: [UInt8] = [UInt8](repeating: 0, count: side * side)
        let drawn: Bool = pixels.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.draw(source, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        return drawn && (pixels.max() ?? 255) < 4
    }

    private func screen(_ name: String) {
        let shot: XCTAttachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func back() {
        let chats: XCUIElement = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Back")).firstMatch
        if chats.exists {
            chats.tap()
        } else {
            app.navigationBars.buttons.firstMatch.tap()
        }
        sleep(1)
    }

    private func ring(_ agentId: String, _ reason: String) {
        guard var address = URLComponents(string: socket) else { return }
        address.scheme = address.scheme == "wss" ? "https" : "http"
        address.path = "/api/dev/ring"
        guard let url = address.url else { return }
        var request: URLRequest = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["agentId": agentId, "reason": reason])
        URLSession.shared.dataTask(with: request).resume()
    }
}
