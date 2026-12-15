import XCTest

class CrewUITestCase: XCTestCase {
    var app: XCUIApplication = XCUIApplication()
    let springboard: XCUIApplication = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    let socket: String = ProcessInfo.processInfo.environment["CREW_SOCKET"] ?? "ws://127.0.0.1:4831/ws"

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-crew.serverURL", socket, "-crewDraftsReset", "YES"]
        app.launch()
        dismissAlerts()
    }

    func relaunchKeepingDrafts() {
        app.terminate()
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

    func agentSays(_ agentId: String, _ text: String) {
        guard var address = URLComponents(string: socket) else {
            XCTFail("no server address in \(socket)")
            return
        }
        address.scheme = address.scheme == "wss" ? "https" : "http"
        address.path = "/api/dev/agent-message"
        guard let url = address.url else {
            XCTFail("no server address in \(socket)")
            return
        }
        var request: URLRequest = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["agentId": agentId, "text": text])
        let done: XCTestExpectation = expectation(description: "agent message")
        var failure: String? = nil
        URLSession.shared.dataTask(with: request) { (data: Data?, response: URLResponse?, error: Error?) in
            if let error {
                failure = error.localizedDescription
            } else if let status = (response as? HTTPURLResponse)?.statusCode, status != 200 {
                failure = "HTTP \(status): \(String(decoding: data ?? Data(), as: UTF8.self))"
            }
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 15)
        XCTAssertNil(failure, "the fake server did not take the agent message: \(failure ?? "")")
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
