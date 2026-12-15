import XCTest

final class JumpDownTests: CrewUITestCase {
    func testJumpDownShowsOnlyAwayFromTheBottomAndScrollsToTheNewestMessage() throws {
        openChat("Claude Workers")
        let newest: XCUIElement = message("~/crew-snapshot/server.log")
        let composer: XCUIElement = app.buttons["Attach"]
        XCTAssertTrue(newest.waitForExistence(timeout: 10), "no newest message in the chat")
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "no composer")

        scrollDown()
        attach("jump-at-bottom")
        XCTAssertTrue(atBottom(newest, composer: composer), "the chat is not at the bottom after scrolling down: newest \(newest.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button is there at the bottom of the chat")

        scrollUp()
        attach("jump-away")
        XCTAssertFalse(atBottom(newest, composer: composer), "the chat did not scroll up: newest \(newest.frame)")
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button away from the bottom")

        scrollDown()
        attach("jump-scrolled-back-down")
        XCTAssertTrue(atBottom(newest, composer: composer), "the chat is not at the bottom after scrolling back down: newest \(newest.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after scrolling back to the bottom")

        scrollUp()
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button after scrolling up again")
        XCTAssertTrue(jumpDown.isHittable, "the jump-down button cannot be tapped")
        jumpDown.tap()
        settle()
        attach("jump-tapped")
        XCTAssertTrue(atBottom(newest, composer: composer), "the jump-down button did not scroll to the newest message: newest \(newest.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after it scrolled the chat down")
    }

    func testJumpDownFromFarUpInALongChat() throws {
        openChat("Claude Workers")
        jumpFromFarUp("far")
    }

    func testJumpDownFromFarUpWithTheKeyboardOpen() throws {
        openChat("Claude Workers")
        let field: XCUIElement = messageField
        XCTAssertTrue(field.waitForExistence(timeout: 15), "no message field")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard did not open")
        jumpFromFarUp("far-keyboard", keyboard: true)
    }

    func testJumpDownFromFarUpAfterSwitchingChats() throws {
        openChat("Claude Workers")
        XCTAssertTrue(message("~/crew-snapshot/server.log").waitForExistence(timeout: 10), "no newest message in the chat")
        flingUp(times: 3)
        back()
        openChat("RVN")
        XCTAssertTrue(app.buttons["Attach"].waitForExistence(timeout: 10), "the RVN chat did not open")
        back()
        openChat("Claude Workers")
        jumpFromFarUp("far-switched")
    }

    func testSendFromFarUpScrollsToTheSentMessage() throws {
        openChat("Claude Workers")
        let newest: XCUIElement = message("~/crew-snapshot/server.log")
        let composer: XCUIElement = app.buttons["Attach"]
        let field: XCUIElement = messageField
        XCTAssertTrue(newest.waitForExistence(timeout: 10), "no newest message in the chat")
        XCTAssertTrue(field.waitForExistence(timeout: 15), "no message field")
        field.tap()
        field.typeText("Sent from far up")
        let flings: Int = flingUntilUnloaded(newest)
        attach("send-far-up")
        XCTAssertFalse(newest.exists, "the newest message is still loaded after \(flings) flings up: the chat is too short to leave its last rows")
        let send: XCUIElement = app.buttons["Send"]
        XCTAssertTrue(send.waitForExistence(timeout: 3), "no send button")
        send.tap()
        settle()
        attach("send-far-up-sent")
        let sent: XCUIElement = message("Sent from far up")
        XCTAssertTrue(sent.waitForExistence(timeout: 5), "the sent message is not on the screen after sending from \(flings) flings up")
        XCTAssertTrue(sent.frame.maxY <= composer.frame.minY + 2 && sent.frame.minY >= 100, "the sent message is not in view above the composer: sent \(sent.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after sending from far up")
    }

    func testAMessageArrivingAtTheBottomBringsTheChatDownToIt() throws {
        let composer: XCUIElement = openArrivals()
        for round in 1...26 {
            let head: String = String(format: "Arrival %02d at the bottom", round)
            let lines: Int = round % 3 == 0 ? 9 : round % 3
            agentSays("recapp", ([head] + (1..<lines).map { (line: Int) -> String in "Line \(line + 1) of the arrival" }).joined(separator: "\n"))
            let arrived: XCUIElement = message(head)
            XCTAssertTrue(arrived.waitForExistence(timeout: 10), "\(head) did not reach the chat")
            Thread.sleep(forTimeInterval: 1)
            if round <= 2 || round % 9 == 0 {
                attach("arrival-bottom-\(round)")
            }
            XCTAssertTrue(atBottom(arrived, composer: composer), "the chat did not come down to \(head), which arrived while it was at the bottom: arrived \(arrived.frame), composer \(composer.frame)")
            XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 2), "the jump-down button showed when \(head) arrived while the chat was at the bottom")
        }
    }

    func testAMessageArrivingAwayFromTheBottomWaitsForTheButton() throws {
        let composer: XCUIElement = openArrivals()
        scrollUp()
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button away from the bottom")
        agentSays("recapp", "Arrived while scrolled up")
        let arrived: XCUIElement = message("Arrived while scrolled up")
        XCTAssertTrue(arrived.waitForExistence(timeout: 10), "the message did not reach the chat")
        settle()
        attach("arrival-away")
        XCTAssertFalse(atBottom(arrived, composer: composer), "the chat jumped to a message that arrived while it was scrolled up: arrived \(arrived.frame)")
        XCTAssertEqual(jumpDown.label, "1 new messages, scroll down", "the jump-down button does not count the message that arrived while the chat was scrolled up")
        jumpDown.tap()
        settle()
        attach("arrival-away-tapped")
        XCTAssertTrue(atBottom(arrived, composer: composer), "the jump-down button did not bring the chat down to the message that arrived: arrived \(arrived.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after it brought the chat down to the message that arrived")

        scrollUp()
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button after scrolling up again")
        agentSays("recapp", "Arrived again while scrolled up")
        let again: XCUIElement = message("Arrived again while scrolled up")
        XCTAssertTrue(again.waitForExistence(timeout: 10), "the second message did not reach the chat")
        settle()
        scrollDown()
        attach("arrival-away-scrolled-down")
        XCTAssertTrue(atBottom(again, composer: composer), "scrolling down by hand did not reach the message that arrived while the chat was scrolled up: arrived \(again.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after scrolling down by hand to the message that arrived while the chat was scrolled up")

        let flings: Int = flingUntilUnloaded(again)
        XCTAssertFalse(again.exists, "the newest message is still loaded after \(flings) flings up: the chat is too short to leave its last rows")
        agentSays("recapp", "Arrived far up")
        settle()
        attach("arrival-far-up")
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button far up in the chat")
        XCTAssertEqual(jumpDown.label, "1 new messages, scroll down", "the jump-down button does not count the message that arrived far up")
        jumpDown.tap()
        settle()
        attach("arrival-far-up-tapped")
        let far: XCUIElement = message("Arrived far up")
        XCTAssertTrue(far.waitForExistence(timeout: 3), "the jump-down button did not bring the chat down to the message that arrived far up: it is not on the screen")
        XCTAssertTrue(atBottom(far, composer: composer), "the jump-down button did not bring the chat down to the message that arrived far up: arrived \(far.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after it brought the chat down from far up")
    }

    func testMessagesArrivingWithTheKeyboardOpenStayInView() throws {
        let composer: XCUIElement = openArrivals()
        let field: XCUIElement = messageField
        XCTAssertTrue(field.waitForExistence(timeout: 15), "no message field")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard did not open")
        settle()
        agentSays("recapp", "Arrived with the keyboard open\nLine 2 of the arrival\nLine 3 of the arrival")
        let arrived: XCUIElement = message("Arrived with the keyboard open")
        XCTAssertTrue(arrived.waitForExistence(timeout: 10), "the message did not reach the chat")
        settle()
        attach("arrival-keyboard")
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard closed when the message arrived")
        XCTAssertTrue(atBottom(arrived, composer: composer), "the chat did not come down to the message that arrived with the keyboard open: arrived \(arrived.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 2), "the jump-down button showed when a message arrived with the keyboard open at the bottom")

        field.typeText("Ping from the bottom")
        let send: XCUIElement = app.buttons["Send"]
        XCTAssertTrue(send.waitForExistence(timeout: 3), "no send button")
        send.tap()
        XCTAssertTrue(message("Ping from the bottom").waitForExistence(timeout: 5), "the sent message is not in the chat")
        settle()
        agentSays("recapp", "Reply to the ping from the bottom\nLine 2 of the reply\nLine 3 of the reply")
        let reply: XCUIElement = message("Reply to the ping from the bottom")
        XCTAssertTrue(reply.waitForExistence(timeout: 10), "the agent's reply did not reach the chat")
        settle()
        attach("arrival-keyboard-reply")
        XCTAssertTrue(atBottom(reply, composer: composer), "the chat did not come down to the agent's reply: reply \(reply.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 2), "the jump-down button showed when the agent's reply arrived at the bottom")
    }

    private func openArrivals() -> XCUIElement {
        openChat("RECAPP")
        let composer: XCUIElement = app.buttons["Attach"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "the RECAPP chat did not open")
        settle()
        scrollDown()
        var swipes: Int = 0
        while jumpDown.exists && swipes < 24 {
            drag(from: 0.75, to: 0.25)
            swipes += 1
        }
        settle()
        attach("arrival-start")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button is there at the bottom of the RECAPP chat after \(swipes) more swipes down")
        return composer
    }

    private func jumpFromFarUp(_ name: String, keyboard: Bool = false) {
        let newest: XCUIElement = message("~/crew-snapshot/server.log")
        let composer: XCUIElement = app.buttons["Attach"]
        XCTAssertTrue(newest.waitForExistence(timeout: 10), "no newest message in the chat")
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "no composer")
        let flings: Int = flingUntilUnloaded(newest)
        attach("jump-\(name)-up")
        XCTAssertFalse(newest.exists, "the newest message is still loaded after \(flings) flings up: the chat is too short to leave its last rows")
        if keyboard {
            XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard closed while the chat scrolled up")
        }
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button far up in the chat")
        XCTAssertTrue(jumpDown.isHittable, "the jump-down button cannot be tapped far up in the chat")
        jumpDown.tap()
        settle()
        attach("jump-\(name)-tapped")
        XCTAssertTrue(newest.exists, "the jump-down button did not scroll to the newest message from \(flings) flings up: it is not on the screen")
        XCTAssertTrue(atBottom(newest, composer: composer), "the jump-down button did not scroll to the newest message from \(flings) flings up: newest \(newest.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after it scrolled the chat down from far up")
    }

    private func flingUntilUnloaded(_ newest: XCUIElement) -> Int {
        var flings: Int = 0
        while newest.exists && flings < 16 {
            flingUp(times: 1)
            flings += 1
        }
        settle()
        return flings
    }

    private var messageField: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@ AND (label == %@ OR placeholderValue == %@)", [XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue], "Message", "Message")).firstMatch
    }

    private var jumpDown: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ OR label ENDSWITH %@", "Scroll to the latest message", "new messages, scroll down")).firstMatch
    }

    private func back() {
        let button: XCUIElement = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Back to agents")).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5), "no back button in the chat")
        button.tap()
    }

    private func atBottom(_ newest: XCUIElement, composer: XCUIElement) -> Bool {
        guard newest.exists else { return false }
        let end: CGFloat = newest.frame.maxY
        let top: CGFloat = composer.frame.minY
        return end <= top + 2 && end >= top - 120
    }

    private func scrollDown() {
        for _ in 0..<4 {
            drag(from: 0.75, to: 0.25)
        }
        settle()
    }

    private func scrollUp() {
        drag(from: 0.3, to: 0.8)
        drag(from: 0.3, to: 0.8)
        settle()
    }

    private func flingUp(times: Int) {
        for _ in 0..<times {
            let from: XCUICoordinate = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.18))
            let to: XCUICoordinate = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
            from.press(forDuration: 0.01, thenDragTo: to, withVelocity: .fast, thenHoldForDuration: 0)
        }
        Thread.sleep(forTimeInterval: 0.8)
    }

    private func drag(from: CGFloat, to: CGFloat) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to)))
    }

    private func settle() {
        Thread.sleep(forTimeInterval: 1.5)
    }
}
