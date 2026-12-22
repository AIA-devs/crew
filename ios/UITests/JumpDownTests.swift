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
        settle()
        expectDrawn(app.buttons["Attach"], "after the keyboard opened")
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
            let there: Bool = arrived.waitForExistence(timeout: 10)
            Thread.sleep(forTimeInterval: 1)
            expectDrawn(composer, "after \(head) arrived")
            XCTAssertTrue(there, "\(head) did not reach the chat")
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
        let counted: Bool = oneNewMessage.waitForExistence(timeout: 10)
        settle()
        attach("arrival-away")
        XCTAssertFalse(atBottom(arrived, composer: composer), "the chat jumped to a message that arrived while it was scrolled up")
        XCTAssertTrue(counted, "the jump-down button does not count the message that arrived while the chat was scrolled up: \(jumpDown.exists ? jumpDown.label : "no button")")
        jumpDown.tap()
        settle()
        attach("arrival-away-tapped")
        XCTAssertTrue(arrived.waitForExistence(timeout: 3), "the jump-down button did not bring the chat down to the message that arrived: it is not loaded")
        XCTAssertTrue(atBottom(arrived, composer: composer), "the jump-down button did not bring the chat down to the message that arrived: arrived \(arrived.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after it brought the chat down to the message that arrived")

        scrollUp()
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button after scrolling up again")
        agentSays("recapp", "Arrived again while scrolled up")
        let again: XCUIElement = message("Arrived again while scrolled up")
        XCTAssertTrue(oneNewMessage.waitForExistence(timeout: 10), "the jump-down button does not count the second message: \(jumpDown.exists ? jumpDown.label : "no button")")
        settle()
        scrollDown()
        attach("arrival-away-scrolled-down")
        XCTAssertTrue(again.waitForExistence(timeout: 3), "scrolling down by hand did not reach the message that arrived while the chat was scrolled up: it is not loaded")
        XCTAssertTrue(atBottom(again, composer: composer), "scrolling down by hand did not reach the message that arrived while the chat was scrolled up: arrived \(again.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after scrolling down by hand to the message that arrived while the chat was scrolled up")

        let flings: Int = flingUntilUnloaded(again)
        XCTAssertFalse(again.exists, "the newest message is still loaded after \(flings) flings up: the chat is too short to leave its last rows")
        agentSays("recapp", "Arrived far up")
        let countedFar: Bool = oneNewMessage.waitForExistence(timeout: 10)
        settle()
        attach("arrival-far-up")
        XCTAssertTrue(countedFar, "the jump-down button does not count the message that arrived far up: \(jumpDown.exists ? jumpDown.label : "no button")")
        jumpDown.tap()
        settle()
        attach("arrival-far-up-tapped")
        let far: XCUIElement = message("Arrived far up")
        XCTAssertTrue(far.waitForExistence(timeout: 3), "the jump-down button did not bring the chat down to the message that arrived far up: it is not on the screen")
        XCTAssertTrue(atBottom(far, composer: composer), "the jump-down button did not bring the chat down to the message that arrived far up: arrived \(far.frame), composer \(composer.frame)")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button stays after it brought the chat down from far up")
    }

    func testAMessageArrivingUnderAFingerAtTheBottomIsNotCounted() throws {
        let composer: XCUIElement = openArrivals()
        agentSaysSoon("recapp", "Arrived under a finger\nLine 2 under a finger", after: 0.6)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)).press(forDuration: 2.5)
        settle()
        let arrived: XCUIElement = message("Arrived under a finger")
        XCTAssertTrue(arrived.waitForExistence(timeout: 5), "the message did not reach the chat")
        attach("arrival-finger")
        XCTAssertTrue(atBottom(arrived, composer: composer), "the chat did not come down to the message that arrived under a finger: arrived \(arrived.frame), composer \(composer.frame)")
        scrollUp()
        XCTAssertTrue(jumpDown.waitForExistence(timeout: 3), "no jump-down button away from the bottom")
        XCTAssertEqual(jumpDown.label, "Scroll to the latest message", "the jump-down button counts a message he has seen")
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

    func testChatsOpenAtTheNewestMessage() throws {
        continueAfterFailure = true
        let composer: XCUIElement = app.buttons["Attach"]
        for round in 1...2 {
            for (name, id) in [("Claude Workers", nil), ("RECAPP", "recapp"), ("RVN", nil), ("HeartBit", "heartbit")] as [(String, String?)] {
                var newest: XCUIElement? = nil
                if let id {
                    let text: String = "Newest \(round) in \(name)"
                    agentSays(id, text)
                    newest = message(text)
                } else if name == "Claude Workers" {
                    newest = message("~/crew-snapshot/server.log")
                }
                for visit in ["first", "again"] {
                    openChat(name)
                    XCTAssertTrue(composer.waitForExistence(timeout: 10), "the \(name) chat did not open")
                    settle()
                    let line: Bool = message("Unread messages").exists
                    let there: Bool = newest.map { atBottom($0, composer: composer) } ?? !jumpDown.exists
                    let gap: Double = emptyBand(composer)
                    if !line, !there || jumpDown.exists || gap > 0.33 {
                        attach("open-\(round)-\(name)-\(visit)")
                    }
                    if line {
                        attach("open-\(round)-\(name)-\(visit)-unread")
                    }
                    XCTAssertTrue(line || there, "round \(round): the \(name) chat opened (\(visit)) away from its newest message: \(newest.map { $0.exists ? "\($0.frame)" : "not loaded" } ?? "jump-down button"), composer \(composer.frame)")
                    XCTAssertTrue(line || !jumpDown.exists, "round \(round): the \(name) chat opened (\(visit)) with the jump-down button")
                    XCTAssertLessThan(gap, 0.33, "round \(round): the \(name) chat opened (\(visit)) with an empty stretch over \(Int(gap * 100))% of it")
                    back()
                }
            }
        }
    }

    func testTheKeyboardKeepsTheNewestMessageInView() throws {
        let composer: XCUIElement = openArrivals()
        continueAfterFailure = true
        for round in 1...5 {
            let text: String = "Before the keyboard \(round)"
            agentSays("recapp", ([text] + (0..<(round * 5)).map { (line: Int) -> String in "Line \(line + 2) before the keyboard" }).joined(separator: "\n"))
            let newest: XCUIElement = message(text)
            XCTAssertTrue(newest.waitForExistence(timeout: 10), "\(text) did not reach the chat")
            settle()
            messageField.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard did not open")
            settle()
            expectNewest(newest, composer: composer, "keyboard-open-\(round)")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
            settle()
            if !jumpDown.exists {
                expectNewest(newest, composer: composer, "keyboard-closed-\(round)")
            }
            scrollDown()
        }
    }

    func testSendsInARowStayInView() throws {
        let composer: XCUIElement = openArrivals()
        continueAfterFailure = true
        let field: XCUIElement = messageField
        XCTAssertTrue(field.waitForExistence(timeout: 15), "no message field")
        field.tap()
        let send: XCUIElement = app.buttons["Send"]
        for round in 1...26 {
            let text: String = String(format: "Row %02d", round)
            type(round % 3 == 0 ? text + "\nsecond line\nthird line\nfourth line\nfifth line" : text, into: field)
            XCTAssertTrue(send.waitForExistence(timeout: 3), "no send button")
            if round % 2 == 0 {
                let answer: String = (["Answer \(round)"] + (0..<(round % 5 * 6)).map { (line: Int) -> String in "Line \(line + 2) of the answer" }).joined(separator: "\n")
                agentSaysSoon("recapp", answer, after: 0.35)
            }
            send.tap()
            Thread.sleep(forTimeInterval: 0.4)
            let first: Double = emptyBand(composer)
            Thread.sleep(forTimeInterval: 0.5)
            let sent: XCUIElement = message(text)
            let shown: Bool = round % 2 == 0 || (sent.exists && sent.frame.minY >= 60 && sent.frame.maxY <= composer.frame.minY + 2)
            let gap: Double = max(first, emptyBand(composer))
            if !shown || jumpDown.exists || gap > 0.33 || round <= 3 {
                attach("row-\(round)-sent")
            }
            XCTAssertTrue(shown, "\(text) is not in view above the composer after sending: \(sent.exists ? "\(sent.frame)" : "not loaded"), composer \(composer.frame)")
            XCTAssertFalse(jumpDown.exists, "the jump-down button showed after sending \(text)")
            XCTAssertLessThan(gap, 0.33, "an empty stretch over \(Int(gap * 100))% of the chat after sending \(text)")
            Thread.sleep(forTimeInterval: 1.4)
            if round % 2 == 0 {
                let answer: XCUIElement = message("Answer \(round)")
                XCTAssertTrue(answer.exists && answer.frame.maxY <= composer.frame.minY + 200, "the answer to \(text) is not in the chat: \(answer.exists ? "\(answer.frame)" : "not loaded")")
            }
        }
    }

    func testSendsRightAfterOpeningAChatStayInView() throws {
        continueAfterFailure = true
        let composer: XCUIElement = app.buttons["Attach"]
        for round in 1...4 {
            for name in ["HeartBit", "RECAPP"] {
                let id: String = name == "RECAPP" ? "recapp" : "heartbit"
                openChat(name)
                let field: XCUIElement = messageField
                XCTAssertTrue(field.waitForExistence(timeout: 10), "the \(name) chat did not open")
                field.tap()
                let text: String = "Quick \(round) to \(name)"
                type(round % 2 == 0 ? text + "\nsecond line\nthird line\nfourth line" : text, into: field)
                agentSaysSoon(id, (["Quick answer \(round)"] + (0..<(round * 7)).map { (line: Int) -> String in "Line \(line + 2) of the quick answer" }).joined(separator: "\n"), after: 0.35)
                app.buttons["Send"].tap()
                Thread.sleep(forTimeInterval: 0.4)
                let first: Double = emptyBand(composer)
                settle()
                let gap: Double = max(first, emptyBand(composer))
                if gap > 0.33 || jumpDown.exists || round == 1 {
                    attach("quick-\(round)-\(name)")
                }
                XCTAssertLessThan(gap, 0.33, "round \(round): an empty stretch over \(Int(gap * 100))% of the \(name) chat after a send right after opening it")
                XCTAssertFalse(jumpDown.exists, "round \(round): the jump-down button showed after a send right after opening the \(name) chat")
                back()
            }
        }
    }

    private func openArrivals() -> XCUIElement {
        openChat("RECAPP")
        let composer: XCUIElement = app.buttons["Attach"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "the RECAPP chat did not open")
        settle()
        scrollDown()
        if jumpDown.exists {
            attach("arrival-start-away")
            jumpDown.tap()
            settle()
        }
        attach("arrival-start")
        XCTAssertTrue(jumpDown.waitForNonExistence(timeout: 3), "the jump-down button is there at the bottom of the RECAPP chat")
        return composer
    }

    private func expectNewest(_ newest: XCUIElement, composer: XCUIElement, _ name: String) {
        let there: Bool = newest.exists && newest.frame.maxY <= composer.frame.minY + 2 && newest.frame.maxY >= composer.frame.minY - 120
        let gap: Double = emptyBand(composer)
        if !there || jumpDown.exists || gap > 0.33 || name.hasSuffix("-1") {
            attach(name)
        }
        XCTAssertTrue(there, "\(name): the newest message is not in view: \(newest.exists ? "\(newest.frame)" : "not loaded"), composer \(composer.frame)")
        XCTAssertFalse(jumpDown.exists, "\(name): the jump-down button is there")
        XCTAssertLessThan(gap, 0.33, "\(name): an empty stretch over \(Int(gap * 100))% of the chat")
    }

    private func expectDrawn(_ composer: XCUIElement, _ when: String) {
        let gap: Double = emptyBand(composer)
        guard gap >= 0.33 else { return }
        attach("empty-chat")
        XCTFail("the history is empty \(when): nothing is drawn over \(Int(gap * 100))% of the chat")
    }

    private func type(_ text: String, into field: XCUIElement) {
        let head: String = String(text.prefix(while: { (letter: Character) -> Bool in letter != "\n" }))
        var typed: String = ""
        for _ in 0..<3 {
            field.typeText(text)
            typed = (field.value as? String) ?? ""
            if typed.hasPrefix(head) { return }
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: typed.count + 3))
        }
        XCTFail("the keyboard typed \(typed) instead of \(head)")
    }

    private func emptyBand(_ composer: XCUIElement) -> Double {
        let screen: CGRect = app.frame
        let end: CGFloat = composer.frame.minY - 8
        guard let picture = app.screenshot().image.cgImage, screen.height > 0, end > 220 else { return 1 }
        let scale: CGFloat = CGFloat(picture.width) / screen.width
        guard let part = picture.cropping(to: CGRect(x: 0, y: 120 * scale, width: screen.width * 0.94 * scale, height: (end - 120) * scale)) else { return 1 }
        let width: Int = part.width / 3
        let height: Int = part.height / 3
        var pixels: [UInt8] = [UInt8](repeating: 0, count: width * height * 4)
        let drawn: Bool = pixels.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(part, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return 1 }
        var run: Int = 0
        var longest: Int = 0
        for y in 0..<height {
            let start: Int = y * width * 4
            var plain: Bool = true
            for x in 0..<width where plain {
                for channel in 0..<3 {
                    let here: Int = Int(pixels[start + x * 4 + channel])
                    let edge: Int = Int(pixels[start + channel])
                    if abs(here - edge) > 9 {
                        plain = false
                    }
                }
            }
            run = plain ? run + 1 : 0
            longest = max(longest, run)
        }
        return Double(longest) / Double(height)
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
        while flings < 16 && (flings < 5 || newest.exists) {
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

    private var oneNewMessage: XCUIElement {
        app.buttons["1 new messages, scroll down"]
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
