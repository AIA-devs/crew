import XCTest
import UIKit
import ImageIO
import UniformTypeIdentifiers

final class GifTests: CrewUITestCase {
    func testGIFPlaysInTheChatFullScreenAndInTheFileViewer() {
        openChat("Chats")
        let bubble: XCUIElement = app.buttons["Image loop.gif"].firstMatch
        var found: Bool = bubble.waitForExistence(timeout: 30)
        for _ in 0..<8 where !(found && bubble.isHittable) {
            app.swipeDown()
            found = bubble.waitForExistence(timeout: 2)
        }
        XCTAssertTrue(found && bubble.isHittable, "no seeded GIF in the Chats chat")
        expectPlaying(bubble, "gif-bubble", "the GIF in the chat")

        bubble.tap()
        let close: XCUIElement = app.buttons["Close"]
        XCTAssertTrue(close.waitForExistence(timeout: 10), "the GIF did not open full screen")
        expectPlaying(app.windows.firstMatch, "gif-viewer", "the GIF opened full screen")
        XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10), "no Share button for the GIF opened full screen")
        close.tap()
        XCTAssertTrue(bubble.waitForExistence(timeout: 10), "the chat did not come back after closing the GIF")

        openLink("~/crew-snapshot/loop.gif")
        let shown: XCUIElement = app.images["loop.gif"]
        let target: XCUIElement = shown.waitForExistence(timeout: 15) ? shown : app.windows.firstMatch
        expectPlaying(target, "gif-file", "the GIF opened by its link")
    }

    func testPastedGIFStaysAGIFAndPlays() throws {
        openChat("Chats")
        let data: Data = try XCTUnwrap(GifTests.twoColorGIF(), "could not make a GIF")
        UIPasteboard.general.setData(data, forPasteboardType: UTType.gif.identifier)
        let attachButton: XCUIElement = app.buttons["Attach"]
        XCTAssertTrue(attachButton.waitForExistence(timeout: 15), "no Attach button in the composer")
        attachButton.tap()
        let paste: XCUIElement = app.buttons["Paste Image"]
        XCTAssertTrue(paste.waitForExistence(timeout: 5), "no Paste Image in the Attach menu")
        paste.tap()
        allowPaste()

        let tile: XCUIElement = labelled("Pasted image.gif")
        if !tile.waitForExistence(timeout: 20) {
            attach("gif-paste-no-tile")
            XCTFail("the pasted GIF is not in the composer as Pasted image.gif (a pasted GIF used to become a still PNG)")
            return
        }
        let ready: XCUIElement = labelled("Pasted image.gif, ready")
        XCTAssertTrue(ready.waitForExistence(timeout: 30), "the pasted GIF did not upload: \(tile.label)")
        expectPlaying(ready, "gif-paste-tile", "the pasted GIF in the composer")

        let send: XCUIElement = app.buttons["Send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), "no Send button")
        send.tap()
        let sent: XCUIElement = newest(app.buttons.matching(NSPredicate(format: "label == %@", "Image Pasted image.gif")))
        XCTAssertTrue(sent.waitForExistence(timeout: 30), "the sent GIF is not in the chat")
        expectPlaying(sent, "gif-paste-sent", "the sent GIF in the chat")
    }

    private func expectPlaying(_ element: XCUIElement, _ name: String, _ what: String) {
        var seen: Set<String> = []
        var shot: XCUIScreenshot? = nil
        let end: Date = Date().addingTimeInterval(10)
        while Date() < end {
            let screen: XCUIScreenshot = XCUIScreen.main.screenshot()
            if let color = centerColor(screen, of: element) {
                seen.insert(color)
                if color == "red" || color == "blue" {
                    shot = screen
                }
            }
            if seen.contains("red") && seen.contains("blue") { break }
            usleep(120_000)
        }
        let attachment: XCTAttachment = XCTAttachment(screenshot: shot ?? XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertTrue(seen.contains("red") && seen.contains("blue"), "\(what) does not play: its center showed only \(seen.sorted()) in 10 seconds, the GIF has red and blue frames")
    }

    private func centerColor(_ screen: XCUIScreenshot, of element: XCUIElement) -> String? {
        guard element.exists, let image = screen.image.cgImage else { return nil }
        let box: CGRect = element.frame
        guard box.width > 8, box.height > 8 else { return nil }
        let scale: CGFloat = CGFloat(image.width) / max(app.frame.width, 1)
        let side: CGFloat = 6
        let rect: CGRect = CGRect(x: (box.midX - side / 2) * scale, y: (box.midY - side / 2) * scale, width: side * scale, height: side * scale).integral
        guard let crop = image.cropping(to: rect) else { return nil }
        var pixel: [UInt8] = [0, 0, 0, 0]
        let drawn: Bool = pixel.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.interpolationQuality = .medium
            context.draw(crop, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            return true
        }
        guard drawn else { return nil }
        let red: Int = Int(pixel[0])
        let green: Int = Int(pixel[1])
        let blue: Int = Int(pixel[2])
        if red > 170 && green < 130 && blue < 130 { return "red" }
        if blue > 170 && red < 130 && green < 160 { return "blue" }
        return "other \(red),\(green),\(blue)"
    }

    private func labelled(_ prefix: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    private func newest(_ query: XCUIElementQuery) -> XCUIElement {
        let deadline: Date = Date().addingTimeInterval(30)
        while query.count == 0 && Date() < deadline {
            usleep(250_000)
        }
        let all: [XCUIElement] = query.allElementsBoundByIndex
        return all.max { (a: XCUIElement, b: XCUIElement) -> Bool in a.frame.minY < b.frame.minY } ?? query.firstMatch
    }

    private func openLink(_ path: String) {
        let link: XCUIElement = app.links.matching(NSPredicate(format: "label BEGINSWITH %@", path)).firstMatch
        if link.waitForExistence(timeout: 5) {
            link.tap()
            return
        }
        let row: XCUIElement = message(path)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no message with \(path)")
        row.tap()
    }

    private func allowPaste() {
        let allow: XCUIElement = springboard.buttons["Allow Paste"]
        if allow.waitForExistence(timeout: 6) {
            allow.tap()
            return
        }
        let inApp: XCUIElement = app.buttons["Allow Paste"]
        if inApp.waitForExistence(timeout: 2) {
            inApp.tap()
        }
    }

    static func twoColorGIF() -> Data? {
        let output: NSMutableData = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output as CFMutableData, UTType.gif.identifier as CFString, 2, nil) else { return nil }
        CGImageDestinationSetProperties(destination, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
        for color in [UIColor(red: 229 / 255, green: 72 / 255, blue: 77 / 255, alpha: 1), UIColor(red: 62 / 255, green: 99 / 255, blue: 221 / 255, alpha: 1)] {
            let format: UIGraphicsImageRendererFormat = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let image: UIImage = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 140), format: format).image { (context: UIGraphicsImageRendererContext) in
                color.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 200, height: 140))
            }
            guard let frame = image.cgImage else { return nil }
            CGImageDestinationAddImage(destination, frame, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.5]] as CFDictionary)
        }
        guard CGImageDestinationFinalize(destination) else { return nil }
        return output as Data
    }
}
