import XCTest

final class ShareTests: CrewUITestCase {
    func testAFileIsSharedToAPickedChatWithWordsInTheLightTheme() {
        share("light", to: "HeartBit", words: "Please check the timings on page one")
    }

    func testAFileIsSharedToAPickedChatWithWordsInTheDarkTheme() {
        share("dark", to: "RECAPP", words: "Please check the changes on page two")
    }

    private func share(_ theme: String, to name: String, words: String) {
        app.terminate()
        app.launchArguments += ["-crew.theme", theme]
        app.launch()
        openChat("Claude Workers")
        openReport()
        sleep(4)
        app.buttons["More"].firstMatch.tap()
        let download: XCUIElement = app.buttons["Download"]
        XCTAssertTrue(download.waitForExistence(timeout: 5), "no Download in the menu of the file")
        download.tap()
        pickCrew(theme)

        let chat: XCUIElement = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        guard chat.waitForExistence(timeout: 20) else {
            fail("share-\(theme)-no-window", "the window of Crew did not open from the share sheet")
            return
        }
        let file: XCUIElement = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@ AND label ENDSWITH %@", "build-report.pdf, ", "KB")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10), "the shared file is not in the window")
        sleep(3)
        attach("share-\(theme)-1-window")
        chat.tap()
        sleep(1)
        attach("share-\(theme)-2-picked")
        let field: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == %@", "Message to \(name)")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "no field for the words")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard did not open")
        field.typeText(words)
        sleep(1)
        attach("share-\(theme)-3-words")
        app.buttons["Send"].firstMatch.tap()

        XCTAssertTrue(chat.waitForNonExistence(timeout: 20), "the window of Crew did not close after Send")
        sleep(1)
        attach("share-\(theme)-4-back")
        app.terminate()
        app.launch()
        openChat(name)
        let sent: XCUIElement = message(words)
        let arrived: Bool = sent.waitForExistence(timeout: 60)
        sleep(2)
        attach("share-\(theme)-5-chat")
        if !arrived { attachTree("share-\(theme)-chat-tree") }
        XCTAssertTrue(arrived, "the shared message is not in the chat of \(name)")
    }

    private func openReport() {
        let path: String = "~/crew-snapshot/build-report.pdf"
        let link: XCUIElement = app.links.matching(NSPredicate(format: "label BEGINSWITH %@", path)).firstMatch
        XCTAssertTrue(app.buttons["Attach"].waitForExistence(timeout: 30), "the chat did not open")
        let row: XCUIElement = message(path)
        for _ in 0..<14 where !(link.exists && link.isHittable) && !(row.exists && row.isHittable) {
            app.swipeDown(velocity: .slow)
            usleep(600_000)
        }
        let target: XCUIElement = link.exists ? link : row
        XCTAssertTrue(target.isHittable, "no message with \(path) on the screen")
        target.tap()
        XCTAssertTrue(app.buttons["More"].firstMatch.waitForExistence(timeout: 15), "the file viewer did not open")
    }

    private func pickCrew(_ theme: String) {
        let crew: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)", "Crew", XCUIElement.ElementType.cell.rawValue, XCUIElement.ElementType.button.rawValue)).firstMatch
        let shown: Bool = crew.waitForExistence(timeout: 20)
        attach("share-\(theme)-0-sheet")
        guard shown else {
            fail("share-\(theme)-no-crew", "Crew is not in the share sheet")
            return
        }
        XCTAssertEqual(app.cells.matching(NSPredicate(format: "label == %@", "Crew")).count, 1, "Crew stands more than once in the share sheet")
        crew.tap()
    }

    private func fail(_ name: String, _ text: String) {
        attach(name)
        attachTree(name + "-tree")
        XCTFail(text)
    }

    private func attachTree(_ name: String) {
        let tree: XCTAttachment = XCTAttachment(string: app.debugDescription)
        tree.name = name
        tree.lifetime = .keepAlways
        add(tree)
    }
}
