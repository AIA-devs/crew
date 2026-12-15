import XCTest
import UIKit

final class VideoTests: CrewUITestCase {
    func testVideoBubbleShowsItsDurationAndPlaysFullScreen() {
        openChat("Chats")
        let row: XCUIElement = labelled(containing: "Video clip.mp4")
        let found: Bool = reveal(row)
        sleep(2)
        attach("video-chat")
        XCTAssertTrue(found, "no message with the seeded clip.mp4 in view in the Chats chat: \(row.exists ? "\(row.frame) \(row.label)" : "not loaded")")
        guard found else { return }
        XCTAssertTrue(row.label.contains("Video clip.mp4, 0:04"), "the video bubble does not say its duration: \(row.label)")
        let portrait: XCUIElement = labelled(containing: "Video portrait.mov")
        XCTAssertTrue(portrait.exists, "the portrait video portrait.mov is not in the chat")

        let frame: CGRect = row.frame
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.maxX - 160, dy: frame.midY)).tap()
        let player: XCUIElement? = playerControl(timeout: 15)
        XCTAssertNotNil(player, "the video did not open in the player")
        guard player != nil else {
            attach("video-no-player")
            return
        }
        let screen: CGRect = app.frame
        let middle: CGRect = CGRect(x: screen.minX, y: screen.midY - screen.width * 0.28, width: screen.width, height: screen.width * 0.56)
        let (changed, last): (Double, XCUIScreenshot) = playing(in: middle)
        let shot: XCTAttachment = XCTAttachment(screenshot: last)
        shot.name = "video-player"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertGreaterThan(changed, 0.02, "the video does not play: at most \(String(format: "%.3f", changed)) of the picture changed between shots 0.6 s apart")

        closePlayer()
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the chat did not come back after closing the player")
        XCTAssertNil(playerControl(timeout: 2), "the player is still open after Close")
        attach("video-closed")

        openLink("~/crew-snapshot/clip.mp4")
        let title: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "clip.mp4", "~/crew-snapshot/clip.mp4")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 15), "the file viewer for ~/crew-snapshot/clip.mp4 did not open")
        XCTAssertTrue(app.buttons["Done"].exists, "the file viewer has no Done button")
        let play: XCUIElement = app.buttons["Play"].firstMatch
        let inline: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Video clip.mp4")).firstMatch
        let shown: Bool = inline.waitForExistence(timeout: 15) && play.waitForExistence(timeout: 5)
        sleep(2)
        attach("video-file-viewer")
        XCTAssertTrue(shown, "the agent's clip.mp4 did not open with a player and a Play button in the file viewer")
        guard shown else { return }
        let region: CGRect = inline.frame
        play.tap()
        let (moved, seen): (Double, XCUIScreenshot) = playing(in: region)
        let viewer: XCTAttachment = XCTAttachment(screenshot: seen)
        viewer.name = "video-file-viewer-playing"
        viewer.lifetime = .keepAlways
        add(viewer)
        XCTAssertGreaterThan(moved, 0.02, "the video in the file viewer does not play: at most \(String(format: "%.3f", moved)) of the picture changed between shots 0.6 s apart")
    }

    func testVideoFromPhotosUploadsAndSends() {
        openChat("Chats")
        let attachButton: XCUIElement = app.buttons["Attach"]
        XCTAssertTrue(attachButton.waitForExistence(timeout: 15), "no Attach button in the composer")
        attachButton.tap()
        let library: XCUIElement = app.buttons["Photo Library"]
        XCTAssertTrue(library.waitForExistence(timeout: 5), "no Photo Library in the Attach menu")
        library.tap()
        sleep(3)
        attach("video-picker")
        guard let video = pickerVideo(timeout: 60) else {
            attach("video-picker-no-video")
            attachTree("video-picker-tree")
            XCTFail("no video in the photo picker (the workflow adds clip.mp4 to the simulator's library)")
            return
        }
        tap(at: CGPoint(x: video.midX, y: video.midY))
        sleep(2)
        attach("video-picker-chosen")
        confirmPicker()
        let tile: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND label ENDSWITH %@", "Video ", ", ready")).firstMatch
        let ready: Bool = tile.waitForExistence(timeout: 60)
        attach("video-picked-tile")
        if !ready {
            attachTree("video-picked-tree")
        }
        XCTAssertTrue(ready, "the picked video did not upload: \(tiles())")
        guard ready else { return }
        let name: String = String(tile.label.dropLast(", ready".count))
        let send: XCUIElement = app.buttons["Send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), "no Send button")
        send.tap()
        let sent: XCUIElement = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Video \(name), ")).firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 30), "the sent video \(name) is not in the chat")
        sleep(2)
        attach("video-picked-sent")
        XCTAssertTrue(sent.label.hasPrefix("Video \(name), 0:04"), "the sent video does not say its duration: \(sent.label)")
    }

    private func labelled(containing part: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    private func reveal(_ element: XCUIElement) -> Bool {
        let height: CGFloat = app.frame.height
        _ = element.waitForExistence(timeout: 10)
        for _ in 0..<16 {
            if element.exists {
                let frame: CGRect = element.frame
                if frame.minY > 90 && frame.maxY < height - 110 { return true }
                if frame.maxY <= height / 2 {
                    app.swipeDown(velocity: .slow)
                } else {
                    app.swipeUp(velocity: .slow)
                }
            } else {
                app.swipeDown(velocity: .slow)
            }
            sleep(1)
        }
        return element.exists && element.frame.minY > 90 && element.frame.maxY < height - 110
    }

    private func playerControl(timeout: TimeInterval) -> XCUIElement? {
        let deadline: Date = Date().addingTimeInterval(timeout)
        repeat {
            for name in ["Close", "Done", "Dismiss"] {
                let button: XCUIElement = app.buttons[name]
                if button.exists { return button }
            }
            let view: XCUIElement = app.otherElements["crew.video.player"]
            if view.exists { return view }
            usleep(250_000)
        } while Date() < deadline
        return nil
    }

    private func closePlayer() {
        let chat: XCUIElement = app.buttons["Attach"]
        for _ in 0..<6 {
            let close: XCUIElement = app.buttons["Close"].firstMatch
            if close.exists, let frame = try? close.snapshot().frame, !frame.isEmpty {
                tap(at: CGPoint(x: frame.midX, y: frame.midY))
                if chat.waitForExistence(timeout: 3) { return }
            } else {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            }
        }
    }

    private func openLink(_ path: String) {
        let link: XCUIElement = app.links.matching(NSPredicate(format: "label BEGINSWITH %@", path)).firstMatch
        if !link.exists {
            _ = reveal(message(path))
        }
        if link.waitForExistence(timeout: 5) {
            link.tap()
            return
        }
        let row: XCUIElement = message(path)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no message with \(path)")
        row.tap()
    }

    private func pickerVideo(timeout: TimeInterval) -> CGRect? {
        let deadline: Date = Date().addingTimeInterval(timeout)
        let cell: XCUIElement = app.images.matching(NSPredicate(format: "label BEGINSWITH[c] %@", "Video,")).firstMatch
        repeat {
            if cell.exists {
                let frame: CGRect = cell.frame
                if frame.width > 40 && frame.height > 40 && app.frame.contains(CGPoint(x: frame.midX, y: frame.midY)) {
                    return frame
                }
            }
            usleep(500_000)
        } while Date() < deadline
        return nil
    }

    private func confirmPicker() {
        for name in ["Add", "Done"] {
            let button: XCUIElement = app.buttons[name]
            if button.waitForExistence(timeout: 3) {
                let frame: CGRect = button.frame
                tap(at: CGPoint(x: frame.midX, y: frame.midY))
                return
            }
        }
        let cancel: XCUIElement = app.buttons["Cancel"].firstMatch
        guard cancel.exists else { return }
        let frame: CGRect = cancel.frame
        tap(at: CGPoint(x: app.frame.maxX - frame.midX, y: frame.midY))
    }

    private func tap(at point: CGPoint) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: point.x, dy: point.y)).tap()
    }

    private func attachTree(_ name: String) {
        let tree: XCTAttachment = XCTAttachment(string: app.debugDescription)
        tree.name = name
        tree.lifetime = .keepAlways
        add(tree)
    }

    private func tiles() -> String {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Video ")).allElementsBoundByIndex.map(\.label).joined(separator: " | ")
    }

    private func playing(in region: CGRect) -> (Double, XCUIScreenshot) {
        let first: (Double, XCUIScreenshot) = motion(in: region)
        if first.0 > 0.02 { return first }
        tap(at: CGPoint(x: region.midX, y: region.midY))
        let play: XCUIElement = app.buttons["Play"].firstMatch
        if play.waitForExistence(timeout: 3) {
            play.tap()
        }
        let again: (Double, XCUIScreenshot) = motion(in: region)
        return again.0 > first.0 ? again : first
    }

    private func motion(in region: CGRect) -> (Double, XCUIScreenshot) {
        var changed: Double = 0
        var last: XCUIScreenshot = XCUIScreen.main.screenshot()
        for _ in 0..<8 {
            usleep(600_000)
            let next: XCUIScreenshot = XCUIScreen.main.screenshot()
            changed = max(changed, difference(last, next, in: region))
            last = next
            if changed > 0.05 { break }
        }
        return (changed, last)
    }

    private func difference(_ a: XCUIScreenshot, _ b: XCUIScreenshot, in region: CGRect) -> Double {
        guard let first = pixels(a, in: region), let second = pixels(b, in: region), first.count == second.count, !first.isEmpty else { return 0 }
        var changed: Int = 0
        var checked: Int = 0
        var at: Int = 0
        while at + 3 < first.count {
            checked += 1
            let delta: Int = abs(Int(first[at]) - Int(second[at])) + abs(Int(first[at + 1]) - Int(second[at + 1])) + abs(Int(first[at + 2]) - Int(second[at + 2]))
            if delta > 40 { changed += 1 }
            at += 4 * 7
        }
        return Double(changed) / Double(max(checked, 1))
    }

    private func pixels(_ screen: XCUIScreenshot, in region: CGRect) -> [UInt8]? {
        guard let image = screen.image.cgImage else { return nil }
        let scale: CGFloat = CGFloat(image.width) / max(app.frame.width, 1)
        let rect: CGRect = CGRect(x: region.minX * scale, y: region.minY * scale, width: region.width * scale, height: region.height * scale).integral
        guard let crop = image.cropping(to: rect) else { return nil }
        let width: Int = crop.width
        let height: Int = crop.height
        var data: [UInt8] = [UInt8](repeating: 0, count: width * height * 4)
        let drawn: Bool = data.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(crop, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return drawn ? data : nil
    }
}
