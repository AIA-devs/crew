import XCTest

final class LookTests: CrewUITestCase {
    func testScreensInTheLightTheme() throws {
        screens("light")
    }

    func testScreensInTheDarkTheme() throws {
        screens("dark")
    }

    private func screens(_ mode: String) {
        continueAfterFailure = true
        XCUIDevice.shared.appearance = mode == "dark" ? .dark : .light
        sleep(3)
        app.terminate()
        launchFromTheHomeScreen(mode)
        app.launchArguments += ["-crew.theme", mode]
        app.launch()
        dismissAlerts()

        XCTAssertTrue(app.buttons["flock.open"].waitForExistence(timeout: 30), "no chats list")
        sleep(2)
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

        openFromTheToolbar("Settings")
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 10), "the settings did not open")
        sleep(1)
        attach("look-\(mode)-settings")
        app.buttons["Done"].tap()
        sleep(1)

        openFromTheToolbar("New agent")
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout: 10), "the new agent sheet did not open")
        sleep(1)
        attach("look-\(mode)-new-agent")
        app.buttons["Cancel"].tap()
        sleep(1)

        openChat("Claude Workers")
        app.buttons["Call Claude Workers"].tap()
        dismissAlerts()
        let end: XCUIElement = app.buttons["End call"]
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

    private func launchFromTheHomeScreen(_ mode: String) {
        XCUIDevice.shared.press(.home)
        let icon: XCUIElement = springboard.icons["Crew"].firstMatch
        guard icon.waitForExistence(timeout: 5) else { return }
        if !icon.isHittable { springboard.swipeLeft() }
        sleep(1)
        screen("look-\(mode)-home")
        icon.tap()
        for step in 1...4 { screen("look-\(mode)-launch-\(step)") }
        app.terminate()
    }

    private func screen(_ name: String) {
        let shot: XCTAttachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func openFromTheToolbar(_ name: String) {
        let button: XCUIElement = app.buttons[name].firstMatch
        if !button.exists {
            app.buttons["More"].firstMatch.tap()
            XCTAssertTrue(button.waitForExistence(timeout: 5), "no \(name) in the toolbar or in its menu")
        }
        button.tap()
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
