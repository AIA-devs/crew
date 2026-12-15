import XCTest

final class DraftTests: CrewUITestCase {
    func testTheDraftAndTheReplySurviveSwitchingChatsAndAKill() throws {
        let typed: String = "Draft typed before the kill DRAFTKEPT"
        let cancel: XCUIElement = app.buttons["Cancel reply"]
        openChat("Claude Workers")
        let report: XCUIElement = message("Собрал Mac-версию")
        reveal(report)
        report.doubleTap()
        XCTAssertTrue(cancel.waitForExistence(timeout: 4), "a double tap on the message did not start a reply")
        let field: XCUIElement = messageField
        XCTAssertTrue(field.waitForExistence(timeout: 10), "no message field")
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) {
            field.tap()
        }
        field.typeText(typed)
        XCTAssertEqual(text(of: messageField), typed)

        back()
        openChat("RVN")
        XCTAssertTrue(app.buttons["Attach"].waitForExistence(timeout: 10), "the RVN chat did not open")
        XCTAssertFalse(cancel.exists, "the reply of another chat shows in RVN")
        XCTAssertEqual(text(of: messageField), "", "the draft of another chat shows in RVN")
        back()
        openChat("Claude Workers")
        XCTAssertTrue(cancel.waitForExistence(timeout: 5), "the reply was lost after switching chats")
        XCTAssertEqual(text(of: messageField), typed, "the draft was lost after switching chats")
        attach("draft-after-switching")

        Thread.sleep(forTimeInterval: 1.5)
        relaunchKeepingDrafts()
        openChat("Claude Workers")
        XCTAssertTrue(cancel.waitForExistence(timeout: 10), "the reply was lost when the app was killed")
        XCTAssertTrue(app.staticTexts["Reply to Claude Workers"].exists, "the reply bar does not name the agent after the restart")
        XCTAssertTrue(messageField.waitForExistence(timeout: 10), "no message field after the restart")
        XCTAssertEqual(text(of: messageField), typed, "the draft was lost when the app was killed")
        attach("draft-after-kill")

        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 4), "the reply bar did not close")
        clear(messageField)
        XCTAssertEqual(text(of: messageField), "", "the draft did not clear")
        Thread.sleep(forTimeInterval: 1.5)
        relaunchKeepingDrafts()
        openChat("Claude Workers")
        XCTAssertTrue(messageField.waitForExistence(timeout: 10), "no message field after the second restart")
        XCTAssertEqual(text(of: messageField), "", "a cleared draft came back after a restart")
        XCTAssertFalse(cancel.exists, "a cancelled reply came back after a restart")
        attach("draft-cleared-after-kill")
    }

    private var messageField: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@ AND (label == %@ OR placeholderValue == %@)", [XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue], "Message", "Message")).firstMatch
    }

    private func clear(_ field: XCUIElement) {
        for _ in 0..<5 {
            let left: Int = text(of: field).count
            guard left > 0 else { return }
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.85)).tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard did not open")
            Thread.sleep(forTimeInterval: 0.5)
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: left + 3))
            Thread.sleep(forTimeInterval: 0.5)
        }
    }

    private func text(of field: XCUIElement) -> String {
        (field.value as? String) ?? ""
    }

    private func back() {
        let button: XCUIElement = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Back to agents")).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5), "no back button in the chat")
        button.tap()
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
}
