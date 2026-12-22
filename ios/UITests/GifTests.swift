import XCTest
import UIKit
import ImageIO
import UniformTypeIdentifiers

final class GifTests: CrewUITestCase {
    struct Sample {
        let kind: String
        let center: CGPoint?
    }

    func testGIFPlaysInTheChatFullScreenAndInTheFileViewer() {
        openChat("Chats")
        let row: XCUIElement = labelled(containing: "Image loop.gif")
        XCTAssertTrue(app.buttons["Attach"].waitForExistence(timeout: 30), "the Chats chat did not open")
        _ = row.waitForExistence(timeout: 5)
        let found: Bool = bringIntoView(row)
        attach("gif-chat-opened")
        XCTAssertTrue(found, "no message with the seeded GIF in view in the Chats chat: \(row.exists ? "\(row.frame)" : "not loaded")")
        guard found else { return }
        let inChat: Sample? = expectPlaying(row.frame, "gif-bubble", "the GIF in the chat")

        guard let center = inChat?.center else {
            XCTFail("the GIF was not found on the screen to open it")
            return
        }
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: center.x, dy: center.y)).tap()
        let close: XCUIElement = app.buttons["Close"]
        XCTAssertTrue(close.waitForExistence(timeout: 10), "the GIF did not open full screen")
        sleep(1)
        expectPlaying(app.frame, "gif-viewer", "the GIF opened full screen")
        XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10), "no Share button for the GIF opened full screen")
        close.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the chat did not come back after closing the GIF")

        openLink("~/crew-snapshot/loop.gif")
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 15) || app.navigationBars.firstMatch.waitForExistence(timeout: 5), "the file viewer did not open")
        sleep(1)
        let screen: CGRect = app.frame
        expectPlaying(CGRect(x: screen.minX, y: screen.minY + 120, width: screen.width, height: screen.height - 120), "gif-file", "the GIF opened by its link")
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

        let remove: XCUIElement = app.buttons["Remove Pasted image.gif"]
        if !remove.waitForExistence(timeout: 20) {
            attach("gif-paste-no-tile")
            XCTFail("the pasted GIF is not in the composer as Pasted image.gif (a pasted GIF used to become a still Pasted image.png)")
            return
        }
        let ready: XCUIElement = labelled(containing: "Pasted image.gif, ready")
        XCTAssertTrue(ready.waitForExistence(timeout: 30), "the pasted GIF did not upload")
        let corner: CGRect = remove.frame
        let tile: CGRect = CGRect(x: corner.midX + 5 - 64, y: corner.midY - 5, width: 64, height: 64)
        expectPlaying(tile, "gif-paste-tile", "the pasted GIF in the composer")

        let send: XCUIElement = app.buttons["Send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), "no Send button")
        send.tap()
        let sent: XCUIElement = newest(containing: "Image Pasted image.gif")
        XCTAssertTrue(sent.waitForExistence(timeout: 30), "the sent GIF is not in the chat")
        sleep(1)
        expectPlaying(sent.frame, "gif-paste-sent", "the sent GIF in the chat")
    }

    @discardableResult
    private func expectPlaying(_ region: CGRect, _ name: String, _ what: String) -> Sample? {
        var seen: Set<String> = []
        var last: Sample? = nil
        var shot: XCUIScreenshot? = nil
        let end: Date = Date().addingTimeInterval(10)
        while Date() < end {
            let screen: XCUIScreenshot = XCUIScreen.main.screenshot()
            if let sample = sample(screen, in: region) {
                seen.insert(sample.kind)
                if sample.center != nil {
                    last = sample
                    shot = screen
                }
            }
            if seen.contains("red") && seen.contains("blue") { break }
            usleep(UInt32.random(in: 60_000...260_000))
        }
        let attachment: XCTAttachment = XCTAttachment(screenshot: shot ?? XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertTrue(seen.contains("red") && seen.contains("blue"), "\(what) does not play: \(region) showed only \(seen.sorted()) in 10 seconds, the GIF has red and blue frames")
        return last
    }

    private func sample(_ screen: XCUIScreenshot, in region: CGRect) -> Sample? {
        guard let image = screen.image.cgImage, region.width > 8, region.height > 8 else { return nil }
        let scale: CGFloat = CGFloat(image.width) / max(app.frame.width, 1)
        let rect: CGRect = CGRect(x: region.minX * scale, y: region.minY * scale, width: region.width * scale, height: region.height * scale).integral
        guard let crop = image.cropping(to: rect) else { return nil }
        let width: Int = crop.width
        let height: Int = crop.height
        var pixels: [UInt8] = [UInt8](repeating: 0, count: width * height * 4)
        let drawn: Bool = pixels.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(crop, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn, width > 0, height > 0 else { return nil }
        func near(_ at: Int, _ r: Int, _ g: Int, _ b: Int) -> Bool {
            abs(Int(pixels[at]) - r) + abs(Int(pixels[at + 1]) - g) + abs(Int(pixels[at + 2]) - b) < 60
        }
        var red: Int = 0
        var blue: Int = 0
        var checked: Int = 0
        var box: CGRect = .null
        let step: Int = max(1, Int((Double(width * height) / 40_000).squareRoot()))
        for y in stride(from: 0, to: height, by: step) {
            for x in stride(from: 0, to: width, by: step) {
                checked += 1
                let at: Int = (y * width + x) * 4
                let isRed: Bool = near(at, 229, 72, 77)
                let isBlue: Bool = !isRed && near(at, 62, 99, 221)
                guard isRed || isBlue else { continue }
                if isRed { red += 1 } else { blue += 1 }
                box = box.union(CGRect(x: x, y: y, width: 1, height: 1))
            }
        }
        let total: Double = Double(max(checked, 1))
        let redShare: Double = Double(red) / total
        let blueShare: Double = Double(blue) / total
        let kind: String
        if redShare >= 0.05 && redShare > blueShare * 4 {
            kind = "red"
        } else if blueShare >= 0.05 && blueShare > redShare * 4 {
            kind = "blue"
        } else {
            kind = String(format: "other (red %.2f, blue %.2f)", redShare, blueShare)
        }
        let center: CGPoint? = box.isNull ? nil : CGPoint(x: region.minX + box.midX / scale, y: region.minY + box.midY / scale)
        return Sample(kind: kind, center: kind == "red" || kind == "blue" ? center : nil)
    }

    private func bringIntoView(_ element: XCUIElement) -> Bool {
        let height: CGFloat = app.frame.height
        for _ in 0..<12 {
            if element.exists {
                let frame: CGRect = element.frame
                if frame.minY > 90 && frame.maxY < height - 110 { return true }
                if frame.maxY <= 90 {
                    app.swipeDown()
                } else {
                    app.swipeUp()
                }
            } else {
                app.swipeDown(velocity: .slow)
            }
            sleep(1)
        }
        return element.exists && element.frame.minY > 90 && element.frame.maxY < height - 110
    }

    private func labelled(containing part: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    private func newest(containing part: String) -> XCUIElement {
        let query: XCUIElementQuery = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part))
        let deadline: Date = Date().addingTimeInterval(30)
        while query.count == 0 && Date() < deadline {
            usleep(250_000)
        }
        let all: [XCUIElement] = query.allElementsBoundByIndex.filter { (element: XCUIElement) -> Bool in element.frame.height > 40 }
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
