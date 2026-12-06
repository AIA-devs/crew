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

    private var jumpDown: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ OR label ENDSWITH %@", "Scroll to the latest message", "new messages, scroll down")).firstMatch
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

    private func drag(from: CGFloat, to: CGFloat) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to)))
    }

    private func settle() {
        Thread.sleep(forTimeInterval: 1.5)
    }
}
