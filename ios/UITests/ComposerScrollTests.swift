import XCTest
import UIKit
import Vision

final class ComposerScrollTests: CrewUITestCase {
    func testTypingKeepsTheEndOfTheTextInView() throws {
        openChat("Claude Workers")
        let field: XCUIElement = composer()
        XCTAssertTrue(field.waitForExistence(timeout: 15), "no composer")
        field.tap()
        for round in 1...5 {
            let words: [String] = (1...12).map { (index: Int) -> String in "\(round)\(String(format: "%02d", index))" }
            field.typeText(words.joined(separator: " ") + " END\(round) ")
            settle()
            let seen: String = try read(field, name: "composer-typed-\(round)")
            XCTAssertTrue(seen.contains("END\(round)"), "after typing round \(round) its end END\(round) is not in the composer, which shows: \(seen)")
        }
        let seen: String = try read(field, name: "composer-typed-done")
        XCTAssertFalse(seen.contains("101 102"), "the composer still shows the first line after eight lines of typing: \(seen)")
    }

    func testPastedTextScrollsToItsEnd() throws {
        openChat("Claude Workers")
        let field: XCUIElement = composer()
        XCTAssertTrue(field.waitForExistence(timeout: 15), "no composer")
        let lines: [String] = ["ALPHA first line"] + (2...29).map { (index: Int) -> String in "Line \(index) of a long pasted text" } + ["OMEGA last line"]
        UIPasteboard.general.string = lines.joined(separator: "\n")
        field.tap()
        settle()
        paste(into: field)
        let deadline: Date = Date().addingTimeInterval(30)
        while (field.value as? String)?.contains("OMEGA") != true && Date() < deadline { Thread.sleep(forTimeInterval: 0.3) }
        settle()
        attach("composer-pasted-screen")
        let pasted: String = try read(field, name: "composer-pasted")
        XCTAssertTrue(pasted.contains("OMEGA"), "the end of the pasted text is not in the composer, which shows: \(pasted)")
        XCTAssertFalse(pasted.contains("ALPHA"), "the composer shows the start of a 30-line paste instead of its end: \(pasted)")
        field.typeText(" AFTER")
        settle()
        let typed: String = try read(field, name: "composer-pasted-typed")
        XCTAssertTrue(typed.contains("AFTER"), "the word typed after the paste is not in the composer, which shows: \(typed)")
        field.typeText(" and more words until this last line wraps onto a new one WRAPPED")
        settle()
        let wrapped: String = try read(field, name: "composer-pasted-wrapped")
        XCTAssertTrue(wrapped.contains("WRAPPED"), "the line typed past the wrap after the paste is not in the composer, which shows: \(wrapped)")
    }

    private func composer() -> XCUIElement {
        let kinds: [UInt] = [XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue]
        return app.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@ AND (label == %@ OR placeholderValue == %@ OR value BEGINSWITH %@ OR value BEGINSWITH %@)", kinds, "Message", "Message", "101 ", "ALPHA ")).firstMatch
    }

    private func paste(into field: XCUIElement) {
        field.press(forDuration: 1.2)
        let item: XCUIElement = app.menuItems["Paste"]
        if item.waitForExistence(timeout: 3) {
            item.tap()
            return
        }
        let button: XCUIElement = app.buttons["Paste"]
        if button.waitForExistence(timeout: 2) {
            button.tap()
            return
        }
        attach("composer-no-paste-menu")
        XCTFail("no Paste in the composer's edit menu")
    }

    private func read(_ element: XCUIElement, name: String) throws -> String {
        let shot: XCUIScreenshot = XCUIScreen.main.screenshot()
        guard let image = shot.image.cgImage else {
            XCTFail("no screenshot for \(name)")
            return ""
        }
        let scale: CGFloat = CGFloat(image.width) / max(app.frame.width, 1)
        let box: CGRect = element.frame
        let rect: CGRect = CGRect(x: box.minX * scale, y: box.minY * scale, width: box.width * scale, height: box.height * scale).integral
        guard let crop = image.cropping(to: rect) else {
            XCTFail("could not crop \(name) to \(box)")
            return ""
        }
        let attachment: XCTAttachment = XCTAttachment(image: UIImage(cgImage: crop))
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        var failures: [String] = []
        for level in [VNRequestTextRecognitionLevel.accurate, .fast] {
            let request: VNRecognizeTextRequest = VNRecognizeTextRequest()
            request.recognitionLevel = level
            request.usesLanguageCorrection = false
            do {
                try VNImageRequestHandler(cgImage: crop, options: [:]).perform([request])
            } catch {
                failures.append("\(error)")
                continue
            }
            let lines: [String] = (request.results ?? []).compactMap { (observation: VNRecognizedTextObservation) -> String? in
                observation.topCandidates(1).first?.string
            }
            let text: String = lines.joined(separator: " | ")
            print("composer text \(name) at \(box): \(text)")
            return text
        }
        XCTFail("Vision could not read \(name): \(failures.joined(separator: "; "))")
        return ""
    }

    private func settle() {
        Thread.sleep(forTimeInterval: 1.2)
    }
}
