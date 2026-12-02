import Foundation
import XCTest
@testable import CrewKit

final class AttachmentTests: XCTestCase {
    func file(_ id: String, _ name: String, _ mime: String, size: Int = 10) -> Attachment {
        Attachment(id: id, name: name, mime: mime, size: size)
    }

    func testMessageAttachmentsDecodeFromTheBody() throws {
        let message = try Fixture.message("message-andrei-attachments.json")
        let list = message.attachments
        XCTAssertEqual(list.map(\.id), ["f0123456789abcdef0123", "f89abcdef0123456789ab", "f00000000000000000001"])
        XCTAssertEqual(list[0], Attachment(id: "f0123456789abcdef0123", name: "photo.jpg", mime: "image/jpeg", size: 482113, width: 2000, height: 1500))
        XCTAssertTrue(list[0].isImage)
        XCTAssertTrue(list[0].isInlineImage)
        XCTAssertEqual(try XCTUnwrap(list[0].aspectRatio), 2000.0 / 1500.0, accuracy: 0.0001)
        XCTAssertEqual(list[1].name, "Отчёт за ноябрь.pdf")
        XCTAssertFalse(list[1].isImage)
        XCTAssertNil(list[1].width)
        XCTAssertEqual(list[2].size, 0)
        XCTAssertNil(list[2].width)
        XCTAssertNil(list[2].height)
        XCTAssertTrue(list[2].isImage)
        XCTAssertFalse(list[2].isInlineImage)
        XCTAssertNil(list[2].aspectRatio)
        XCTAssertEqual(message.text, "")
    }

    func testAttachmentJSONNeedsIdNameAndMime() throws {
        XCTAssertNil(Attachment(json: nil))
        XCTAssertNil(Attachment(json: ["id": "f1", "name": "a"]))
        XCTAssertNil(Attachment(json: ["id": 5, "name": "a", "mime": "text/plain"]))
        XCTAssertNil(Attachment(json: "f1"))
        let bare = try XCTUnwrap(Attachment(json: ["id": "f1", "name": "a.txt", "mime": "text/plain"]))
        XCTAssertEqual(bare, Attachment(id: "f1", name: "a.txt", mime: "text/plain", size: 0))

        let decoded = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"f2","name":"b.png","mime":"IMAGE/PNG","size":"big","width":40,"height":0}"#.utf8))
        XCTAssertEqual(decoded, Attachment(id: "f2", name: "b.png", mime: "IMAGE/PNG", size: 0, width: 40, height: nil))
        XCTAssertTrue(decoded.isImage)
        XCTAssertFalse(decoded.isInlineImage)
        XCTAssertThrowsError(try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"f3","name":"c"}"#.utf8)))
        let full = Attachment(id: "f4", name: "d.gif", mime: "image/gif", size: 12, width: 3, height: 4)
        XCTAssertEqual(try JSONDecoder().decode(Attachment.self, from: JSONEncoder().encode(full)), full)
    }

    func testOnlyTextMessagesCarryAttachments() {
        let body: JSONValue = ["text": "x", "attachments": [["id": "f1", "name": "a.png", "mime": "image/png", "size": 3]]]
        XCTAssertEqual(Message(id: 1, agentId: "rvn", role: .andrei, kind: .text, body: body, createdAt: "").attachments.map(\.id), ["f1"])
        XCTAssertEqual(Message(id: 2, agentId: "rvn", role: .system, kind: .notice, body: body, createdAt: "").attachments, [])
        XCTAssertEqual(Message(id: 3, agentId: "rvn", role: .agent, kind: .question, body: body, createdAt: "").attachments, [])
        XCTAssertEqual(Message(id: 4, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "x", "attachments": "f1"], createdAt: "").attachments, [])
        XCTAssertEqual(Message(id: 5, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "x"], createdAt: "").attachments, [])
    }

    func testSizeLabelsMatchTheWebPage() {
        XCTAssertEqual(AttachmentText.size(0), "0 B")
        XCTAssertEqual(AttachmentText.size(512), "512 B")
        XCTAssertEqual(AttachmentText.size(1023), "1023 B")
        XCTAssertEqual(AttachmentText.size(1024), "1 KB")
        XCTAssertEqual(AttachmentText.size(1536), "2 KB")
        XCTAssertEqual(AttachmentText.size(12 * 1024), "12 KB")
        XCTAssertEqual(AttachmentText.size(1_048_575), "1024 KB")
        XCTAssertEqual(AttachmentText.size(1_048_576), "1.0 MB")
        XCTAssertEqual(AttachmentText.size(1_310_720), "1.3 MB")
        XCTAssertEqual(AttachmentText.size(1_572_864), "1.5 MB")
        XCTAssertEqual(AttachmentText.size(10_485_759), "10.0 MB")
        XCTAssertEqual(AttachmentText.size(10_485_760), "10 MB")
        XCTAssertEqual(AttachmentText.size(12 * 1_048_576), "12 MB")
        XCTAssertEqual(AttachmentText.size(13_107_200), "13 MB")
    }

    func testSummaryAndQuote() {
        let png = file("f1", "a.png", "image/png")
        let jpeg = file("f2", "b.jpg", "image/jpeg")
        let gif = file("f3", "c.gif", "image/gif")
        let pdf = file("f4", "report.pdf", "application/pdf")
        let heic = file("f5", "IMG.HEIC", "image/heic")
        XCTAssertEqual(AttachmentText.summary([]), "")
        XCTAssertEqual(AttachmentText.summary([png]), "Image")
        XCTAssertEqual(AttachmentText.summary([png, jpeg, gif]), "3 images")
        XCTAssertEqual(AttachmentText.summary([pdf]), "report.pdf")
        XCTAssertEqual(AttachmentText.summary([pdf, png, jpeg]), "report.pdf and 2 more")
        XCTAssertEqual(AttachmentText.summary([png, pdf]), "a.png and 1 more")
        XCTAssertEqual(AttachmentText.summary([heic]), "IMG.HEIC")
        XCTAssertEqual(AttachmentText.summary([file("f6", "UP.PNG", "IMAGE/PNG")]), "Image")
        XCTAssertEqual(AttachmentText.quote([]), "")
        XCTAssertEqual(AttachmentText.quote([png]), "Image")
        XCTAssertEqual(AttachmentText.quote([png, jpeg]), "2 images")
        XCTAssertEqual(AttachmentText.quote([pdf]), "report.pdf")
        XCTAssertEqual(AttachmentText.quote([pdf, png]), "report.pdf and 1 more")
    }

    func testAnAttachmentsOnlyMessageIsAReplyTarget() throws {
        let fixture = try Fixture.message("message-andrei-attachments.json")
        XCTAssertTrue(fixture.canBeReplyTarget)
        XCTAssertEqual(ReplyRef.of(fixture), ReplyRef(id: 12, role: .andrei, text: "photo.jpg and 2 more"))
        let images: JSONValue = ["text": "", "attachments": [["id": "f1", "name": "a.png", "mime": "image/png"], ["id": "f2", "name": "b.png", "mime": "image/png"]]]
        XCTAssertEqual(ReplyRef.of(Message(id: 13, agentId: "rvn", role: .andrei, kind: .text, body: images, createdAt: ""))?.text, "2 images")
        let one: JSONValue = ["attachments": [["id": "f1", "name": "a.png", "mime": "image/png"]]]
        XCTAssertEqual(ReplyRef.of(Message(id: 14, agentId: "rvn", role: .andrei, kind: .text, body: one, createdAt: ""))?.text, "Image")
        let withText: JSONValue = ["text": "Смотри **сюда**", "attachments": [["id": "f1", "name": "a.png", "mime": "image/png"]]]
        XCTAssertEqual(ReplyRef.of(Message(id: 15, agentId: "rvn", role: .andrei, kind: .text, body: withText, createdAt: ""))?.text, "Смотри сюда")
        XCTAssertNil(ReplyRef.of(Message(id: 16, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "", "attachments": []], createdAt: "")))
    }

    func testHttpBaseFromTheSocketURL() {
        XCTAssertEqual(FileEndpoint.httpBase(socket: URL(string: "wss://box.tail.ts.net:8443/ws")!)?.absoluteString, "https://box.tail.ts.net:8443")
        XCTAssertEqual(FileEndpoint.httpBase(socket: URL(string: "ws://127.0.0.1:4810/ws")!)?.absoluteString, "http://127.0.0.1:4810")
        XCTAssertEqual(FileEndpoint.httpBase(socket: URL(string: "WSS://claude-box/ws?x=1#top")!)?.absoluteString, "https://claude-box")
        XCTAssertEqual(FileEndpoint.httpBase(socket: URL(string: "https://claude-box:4821/ws")!)?.absoluteString, "https://claude-box:4821")
        XCTAssertEqual(FileEndpoint.httpBase(socket: URL(string: "http://claude-box:4810")!)?.absoluteString, "http://claude-box:4810")
        XCTAssertNil(FileEndpoint.httpBase(socket: URL(string: "ftp://claude-box/ws")!))
        XCTAssertNil(FileEndpoint.httpBase(socket: URL(string: "file:///tmp/ws")!))
        XCTAssertNil(FileEndpoint.httpBase(socket: URL(string: "ws:///ws")!))
        XCTAssertNil(FileEndpoint.httpBase(socket: URL(string: "/ws")!))
    }

    func testUploadAndDownloadURLs() throws {
        let socket = URL(string: "wss://box.tail.ts.net:8443/ws")!
        let name = "Отчёт за ноябрь & план.pdf"
        let upload = try XCTUnwrap(FileEndpoint.upload(socket: socket, agentId: "rvn", name: name))
        XCTAssertEqual(upload.absoluteString, "https://box.tail.ts.net:8443/api/files?agent=rvn&name=%D0%9E%D1%82%D1%87%D1%91%D1%82%20%D0%B7%D0%B0%20%D0%BD%D0%BE%D1%8F%D0%B1%D1%80%D1%8C%20%26%20%D0%BF%D0%BB%D0%B0%D0%BD.pdf")
        let items = URLComponents(url: upload, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(items.map(\.name), ["agent", "name"])
        XCTAssertEqual(items.last?.value, name)
        XCTAssertEqual(FileEndpoint.upload(socket: URL(string: "ws://127.0.0.1:4810/ws")!, agentId: "a b", name: "x.png")?.absoluteString, "http://127.0.0.1:4810/api/files?agent=a%20b&name=x.png")
        XCTAssertEqual(FileEndpoint.download(socket: socket, fileId: "f0123456789abcdef0123")?.absoluteString, "https://box.tail.ts.net:8443/files/f0123456789abcdef0123")
        XCTAssertEqual(FileEndpoint.download(socket: socket, fileId: "a/b c")?.absoluteString, "https://box.tail.ts.net:8443/files/a%2Fb%20c")
        XCTAssertNil(FileEndpoint.upload(socket: URL(string: "ftp://x/ws")!, agentId: "rvn", name: "a"))
        XCTAssertNil(FileEndpoint.download(socket: URL(string: "ftp://x/ws")!, fileId: "f1"))
    }

    func testEncodeComponentMatchesJavaScript() {
        XCTAssertEqual(FileEndpoint.encodeComponent("a b&c=d/é!~*'()#?+"), "a%20b%26c%3Dd%2F%C3%A9!~*'()%23%3F%2B")
        XCTAssertEqual(FileEndpoint.encodeComponent("AZaz09-_."), "AZaz09-_.")
        XCTAssertEqual(FileEndpoint.encodeComponent(""), "")
        XCTAssertEqual(FileEndpoint.encodeComponent("😀"), "%F0%9F%98%80")
    }

    func testSmallImagesAndOtherFilesGoAsTheyAre() {
        XCTAssertEqual(ImageShrink.plan(mime: "image/jpeg", name: "a.jpg", width: 1200, height: 800, bytes: 500_000), ImagePlan(format: .original, width: 1200, height: 800, quality: 1, name: "a.jpg", mime: "image/jpeg"))
        XCTAssertEqual(ImageShrink.plan(mime: "image/png", name: "s.png", width: 2000, height: 2000, bytes: AttachmentLimits.imageSoftMaxBytes).format, .original)
        XCTAssertEqual(ImageShrink.plan(mime: "image/webp", name: "w.webp", width: 900, height: 900, bytes: 80_000).format, .original)
        XCTAssertEqual(ImageShrink.plan(mime: "image/gif", name: "big.gif", width: 4000, height: 4000, bytes: 10_000_000), ImagePlan(format: .original, width: 4000, height: 4000, quality: 1, name: "big.gif", mime: "image/gif"))
        XCTAssertEqual(ImageShrink.plan(mime: "application/pdf", name: "r.pdf", width: 0, height: 0, bytes: 9_000_000).format, .original)
        XCTAssertEqual(ImageShrink.plan(mime: "image/jpeg", name: "x.jpg", width: 0, height: 3000, bytes: 9_000_000).format, .original)
        XCTAssertEqual(ImageShrink.plan(mime: "image/heic", name: "x.heic", width: 4032, height: -1, bytes: 9_000_000).format, .original)
    }

    func testBigJPEGIsScaledToTheLongSide() {
        XCTAssertEqual(ImageShrink.plan(mime: "image/jpeg", name: "IMG_0001.JPG", width: 4032, height: 3024, bytes: 3_000_000), ImagePlan(format: .jpeg, width: 2000, height: 1500, quality: 0.9, name: "IMG_0001.JPG", mime: "image/jpeg"))
        XCTAssertEqual(ImageShrink.plan(mime: "image/jpeg", name: "p.jpg", width: 3024, height: 4032, bytes: 3_000_000), ImagePlan(format: .jpeg, width: 1500, height: 2000, quality: 0.9, name: "p.jpg", mime: "image/jpeg"))
        XCTAssertEqual(ImageShrink.plan(mime: "image/jpeg", name: "heavy.jpg", width: 1800, height: 1200, bytes: 4_000_000), ImagePlan(format: .jpeg, width: 1800, height: 1200, quality: 0.9, name: "heavy.jpg", mime: "image/jpeg"))
        XCTAssertEqual(ImageShrink.plan(mime: "image/jpeg", name: "strip.jpg", width: 100_000, height: 10, bytes: 100).height, 1)
    }

    func testHEICAndWebPBecomeJPEG() {
        XCTAssertTrue(ImageShrink.isHEIC("image/heic"))
        XCTAssertTrue(ImageShrink.isHEIC("IMAGE/HEIF"))
        XCTAssertFalse(ImageShrink.isHEIC("image/jpeg"))
        XCTAssertEqual(ImageShrink.plan(mime: "image/heic", name: "IMG_0002.HEIC", width: 4032, height: 3024, bytes: 2_000_000), ImagePlan(format: .jpeg, width: 2000, height: 1500, quality: 0.9, name: "IMG_0002.jpg", mime: "image/jpeg"))
        XCTAssertEqual(ImageShrink.plan(mime: "image/heif", name: "small.heif", width: 1000, height: 800, bytes: 100_000), ImagePlan(format: .jpeg, width: 1000, height: 800, quality: 0.9, name: "small.jpg", mime: "image/jpeg"))
        XCTAssertEqual(ImageShrink.plan(mime: "image/webp", name: "pic.webp", width: 3000, height: 1000, bytes: 500_000), ImagePlan(format: .jpeg, width: 2000, height: 667, quality: 0.9, name: "pic.jpg", mime: "image/jpeg"))
    }

    func testBigPNGStaysPNGThenFallsBackToJPEG() throws {
        let png = ImageShrink.plan(mime: "image/png", name: "shot.png", width: 2880, height: 1800, bytes: 6_000_000)
        XCTAssertEqual(png, ImagePlan(format: .png, width: 2000, height: 1250, quality: 1, name: "shot.png", mime: "image/png"))
        XCTAssertNil(ImageShrink.next(after: png, encodedBytes: AttachmentLimits.imageSoftMaxBytes))
        let jpeg = try XCTUnwrap(ImageShrink.next(after: png, encodedBytes: 4_000_000))
        XCTAssertEqual(jpeg, ImagePlan(format: .jpeg, width: 2000, height: 1250, quality: 0.88, name: "shot.jpg", mime: "image/jpeg"))
        XCTAssertNil(ImageShrink.next(after: jpeg, encodedBytes: AttachmentLimits.agentImageMaxBytes))
        let lower = try XCTUnwrap(ImageShrink.next(after: jpeg, encodedBytes: 5_000_000))
        XCTAssertEqual(lower.quality, 0.73)
        XCTAssertEqual(try XCTUnwrap(ImageShrink.next(after: lower, encodedBytes: 5_000_000)).quality, 0.58)
        XCTAssertNil(ImageShrink.next(after: ImagePlan(format: .jpeg, width: 1, height: 1, quality: 0.58, name: "a.jpg", mime: "image/jpeg"), encodedBytes: 5_000_000))
    }

    func testJPEGQualityStepsDownToTheFloor() throws {
        var plan = ImageShrink.plan(mime: "image/jpeg", name: "big.jpg", width: 6000, height: 4000, bytes: 12_000_000)
        var qualities: [Double] = [plan.quality]
        while let next = ImageShrink.next(after: plan, encodedBytes: 5_000_000) {
            XCTAssertEqual(next.width, 2000)
            XCTAssertEqual(next.height, 1333)
            XCTAssertEqual(next.name, "big.jpg")
            qualities.append(next.quality)
            plan = next
        }
        XCTAssertEqual(qualities, [0.9, 0.75, 0.6, 0.45])
        XCTAssertNil(ImageShrink.next(after: ImagePlan(format: .original, width: 10, height: 10, quality: 1, name: "a.gif", mime: "image/gif"), encodedBytes: 50_000_000))
    }

    func testRenamed() {
        XCTAssertEqual(ImageShrink.renamed("photo.heic", ext: ".jpg"), "photo.jpg")
        XCTAssertEqual(ImageShrink.renamed("archive.tar.gz", ext: ".jpg"), "archive.tar.jpg")
        XCTAssertEqual(ImageShrink.renamed(".hidden", ext: ".jpg"), ".hidden.jpg")
        XCTAssertEqual(ImageShrink.renamed("noext", ext: ".jpg"), "noext.jpg")
        XCTAssertEqual(ImageShrink.renamed("", ext: ".jpg"), "image.jpg")
        XCTAssertEqual(ImageShrink.renamed("Фото.webp", ext: ".jpg"), "Фото.jpg")
    }

    func testUploadResponses() {
        let ok = Data(#"{"ok":true,"file":{"id":"f1","name":"a.png","mime":"image/png","size":10,"width":2,"height":3}}"#.utf8)
        XCTAssertEqual(UploadResponse.parse(status: 200, body: ok), .success(Attachment(id: "f1", name: "a.png", mime: "image/png", size: 10, width: 2, height: 3)))
        let tooBig = Data(#"{"ok":false,"error":"The file is larger than 25 MB."}"#.utf8)
        XCTAssertEqual(UploadResponse.parse(status: 413, body: tooBig), .failure(.server("The file is larger than 25 MB.")))
        XCTAssertEqual(UploadResponse.parse(status: 502, body: Data("<html>Bad gateway</html>".utf8)), .failure(.status(502)))
        XCTAssertEqual(UploadResponse.parse(status: 200, body: Data(#"{"ok":true}"#.utf8)), .failure(.status(200)))
        XCTAssertEqual(UploadResponse.parse(status: 200, body: Data(#"{"ok":false,"file":{"id":"f1","name":"a","mime":"text/plain"}}"#.utf8)), .failure(.status(200)))
        XCTAssertEqual(UploadResponse.parse(status: 400, body: Data(#"{"ok":false,"error":""}"#.utf8)), .failure(.status(400)))
        XCTAssertEqual(UploadResponse.parse(status: 0, body: Data()), .failure(.status(0)))
        XCTAssertEqual(UploadFailure.server("No such agent.").message, "No such agent.")
        XCTAssertEqual(UploadFailure.status(502).message, "Upload failed (502)")
        XCTAssertEqual(UploadFailure.noConnection.message, "No connection")
        XCTAssertEqual(UploadFailure.cancelled.message, "Cancelled")
    }

    func testLimits() {
        XCTAssertEqual(AttachmentLimits.maxPerMessage, 10)
        XCTAssertEqual(AttachmentLimits.maxFileBytes, 26_214_400)
        XCTAssertEqual(AttachmentLimits.imageSoftMaxBytes, Int(3.5 * 1024 * 1024))
        XCTAssertEqual(AttachmentLimits.agentImageMaxBytes, Int(3.75 * 1024 * 1024))
        XCTAssertEqual(ImageShrink.resizable, ["image/png", "image/jpeg", "image/webp"])
    }
}
