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
        XCTAssertEqual(UploadFailure.unreadable.message, "Couldn’t read the file")
    }

    func testLimits() {
        XCTAssertEqual(AttachmentLimits.maxPerMessage, 10)
        XCTAssertEqual(AttachmentLimits.maxFileBytes, 26_214_400)
        XCTAssertEqual(AttachmentLimits.maxAudioBytes, 524_288_000)
        XCTAssertEqual(AttachmentLimits.imageSoftMaxBytes, Int(3.5 * 1024 * 1024))
        XCTAssertEqual(AttachmentLimits.agentImageMaxBytes, Int(3.75 * 1024 * 1024))
        XCTAssertEqual(ImageShrink.resizable, ["image/png", "image/jpeg", "image/webp"])
    }

    func testAudioMessageCarriesDurationAndTranscript() throws {
        let text = """
        {"t":"message","message":{"id":40,"agentId":"rvn","role":"andrei","kind":"text","createdAt":"2026-12-02T10:00:00.000Z","body":{"text":"Вот запись","attachments":[
          {"id":"fa1","name":"Meeting.m4a","mime":"audio/mp4","size":29360128,"duration":2830.4,"transcript":{"state":"done","id":"ft1","words":8912,"language":"ru","speakers":2,"duration":2830.4}},
          {"id":"fa2","name":"Call.mp3","mime":"audio/mpeg","size":1048576,"transcript":{"state":"pending"}},
          {"id":"fa3","name":"Noise.wav","mime":"audio/wav","size":2048,"duration":3,"transcript":{"state":"failed","error":"The transcription service failed."}},
          {"id":"fa4","name":"Silence.m4a","mime":"audio/x-m4a","size":4096,"duration":"long","transcript":{"state":"skipped","error":"No speech in the recording."}},
          {"id":"fa5","name":"Future.ogg","mime":"audio/ogg","size":10,"duration":-4,"transcript":{"state":"queued","id":"fx"}},
          {"id":"fa6","name":"Odd.flac","mime":"audio/flac","size":10,"transcript":"done"}
        ]}}}
        """
        guard case .message(let message) = try XCTUnwrap(ServerFrame.decode(text)) else {
            return XCTFail("not a message frame")
        }
        let list = message.attachments
        XCTAssertEqual(list.map(\.id), ["fa1", "fa2", "fa3", "fa4", "fa5", "fa6"])
        XCTAssertTrue(list.allSatisfy(\.isAudio))

        XCTAssertEqual(list[0].duration, 2830.4)
        XCTAssertEqual(list[0].transcript, AttachmentTranscript(state: .done, id: "ft1", words: 8912, language: "ru", speakers: 2, duration: 2830.4))
        XCTAssertEqual(list[0].transcript?.fileId, "ft1")
        XCTAssertNil(list[0].transcript?.error)

        XCTAssertNil(list[1].duration)
        XCTAssertEqual(list[1].transcript, AttachmentTranscript(state: .pending))
        XCTAssertNil(list[1].transcript?.fileId)

        XCTAssertEqual(list[2].duration, 3)
        XCTAssertEqual(list[2].transcript?.state, .failed)
        XCTAssertEqual(list[2].transcript?.error, "The transcription service failed.")

        XCTAssertNil(list[3].duration)
        XCTAssertEqual(list[3].transcript?.state, .skipped)
        XCTAssertEqual(list[3].transcript?.error, "No speech in the recording.")

        XCTAssertNil(list[4].duration)
        XCTAssertNil(list[4].transcript)
        XCTAssertEqual(list[4].name, "Future.ogg")
        XCTAssertNil(list[5].transcript)
    }

    func testTranscriptJSONIsLenient() throws {
        XCTAssertNil(AttachmentTranscript(json: nil))
        XCTAssertNil(AttachmentTranscript(json: "done"))
        XCTAssertNil(AttachmentTranscript(json: ["state": "DONE"]))
        XCTAssertNil(AttachmentTranscript(json: ["state": 1]))
        XCTAssertNil(AttachmentTranscript(json: ["id": "ft1"]))
        let messy = try XCTUnwrap(AttachmentTranscript(json: ["state": "done", "id": "", "words": -3, "language": "  ", "speakers": 0, "duration": "x", "error": ""]))
        XCTAssertEqual(messy, AttachmentTranscript(state: .done))
        XCTAssertNil(messy.fileId)
        let failed = try XCTUnwrap(AttachmentTranscript(json: ["state": "failed", "id": "ft9", "error": " Too long. "]))
        XCTAssertNil(failed.fileId)
        XCTAssertEqual(failed.error, "Too long.")
        XCTAssertEqual(AttachmentTranscript(json: ["state": "done", "id": "ft2", "words": 12.0])?.words, 12)
        XCTAssertNil(AttachmentTranscript(json: ["state": "done", "id": "ft2", "words": 12.5])?.words)
    }

    func testTranscriptSurvivesCodableAndUnknownStatesDecodeAsNone() throws {
        let full = Attachment(id: "fa1", name: "Meeting.m4a", mime: "audio/mp4", size: 100, duration: 61.5, transcript: AttachmentTranscript(state: .done, id: "ft1", words: 3, language: "en", speakers: 1, duration: 61.5))
        XCTAssertEqual(try JSONDecoder().decode(Attachment.self, from: JSONEncoder().encode(full)), full)
        let pending = Attachment(id: "fa2", name: "a.mp3", mime: "audio/mpeg", size: 1, transcript: AttachmentTranscript(state: .pending))
        XCTAssertEqual(try JSONDecoder().decode(Attachment.self, from: JSONEncoder().encode(pending)), pending)

        let unknown = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"fa3","name":"b.m4a","mime":"audio/mp4","size":5,"duration":"soon","transcript":{"state":"archived","id":"ft3"}}"#.utf8))
        XCTAssertEqual(unknown, Attachment(id: "fa3", name: "b.m4a", mime: "audio/mp4", size: 5))
        let skipped = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"fa4","name":"c.wav","mime":"audio/wav","duration":0,"transcript":{"state":"skipped","words":"many","error":"Not speech."}}"#.utf8))
        XCTAssertNil(skipped.duration)
        XCTAssertEqual(skipped.transcript, AttachmentTranscript(state: .skipped, error: "Not speech."))
        XCTAssertThrowsError(try JSONDecoder().decode(AttachmentTranscript.self, from: Data(#"{"state":"unknown"}"#.utf8)))
    }

    func testAnUpdatedMessageReplacesTheChipInPlace() throws {
        func frame(_ transcript: String) -> String {
            #"{"t":"message","message":{"id":41,"agentId":"rvn","role":"andrei","kind":"text","createdAt":"2026-12-02T10:00:00.000Z","body":{"text":"","attachments":[{"id":"fa1","name":"Meeting.m4a","mime":"audio/mp4","size":10,"transcript":"#
                + transcript + "}]}}}"
        }
        var state = CrewState()
        state.apply(try XCTUnwrap(ServerFrame.decode(frame(#"{"state":"pending"}"#))))
        XCTAssertEqual(state.messages(for: "rvn").count, 1)
        XCTAssertEqual(state.messages(for: "rvn").first?.attachments.first?.transcript?.state, .pending)
        state.apply(try XCTUnwrap(ServerFrame.decode(frame(#"{"state":"done","id":"ft1","words":8912}"#))))
        XCTAssertEqual(state.messages(for: "rvn").count, 1)
        XCTAssertEqual(state.messages(for: "rvn").first?.attachments.first?.transcript, AttachmentTranscript(state: .done, id: "ft1", words: 8912))
    }

    func testAudioIsKnownByTypeOrExtension() {
        XCTAssertTrue(file("a", "x", "audio/mp4").isAudio)
        XCTAssertTrue(file("a", "x.bin", "AUDIO/X-M4A").isAudio)
        for ext in ["m4a", "mp3", "wav", "aac", "caf", "ogg", "oga", "opus", "flac", "amr", "aif", "aiff", "weba"] {
            XCTAssertTrue(file("a", "Recording.\(ext)", "application/octet-stream").isAudio, ext)
            XCTAssertTrue(AudioFiles.isAudio(mime: "", name: "REC.\(ext.uppercased())"), ext)
            XCTAssertTrue(AudioFiles.mime(forName: "r.\(ext)")?.hasPrefix("audio/") ?? false, ext)
        }
        XCTAssertFalse(file("a", "movie.mp4", "video/mp4").isAudio)
        XCTAssertFalse(file("a", "notes.txt", "text/plain").isAudio)
        XCTAssertFalse(file("a", "m4a", "application/octet-stream").isAudio)
        XCTAssertFalse(file("a", ".m4a", "application/octet-stream").isAudio)
        XCTAssertFalse(file("a", "archive.m4a.zip", "application/zip").isAudio)
        XCTAssertEqual(AudioFiles.mime(forName: "Meeting.m4a"), "audio/mp4")
        XCTAssertEqual(AudioFiles.mime(forName: "a.MP3"), "audio/mpeg")
        XCTAssertNil(AudioFiles.mime(forName: "a.pdf"))
        XCTAssertNil(AudioFiles.mime(forName: "noext"))
        XCTAssertEqual(AudioFiles.fileExtension("a.b.M4A"), "m4a")
        XCTAssertEqual(AudioFiles.fileExtension("noext"), "")
    }

    func testPerFileLimit() {
        let audioLimit = 500 * 1024 * 1024
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "audio/mp4", name: "a.m4a"), audioLimit)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "application/octet-stream", name: "a.m4a"), audioLimit)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "application/pdf", name: "a.pdf"), AttachmentLimits.maxFileBytes)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "video/mp4", name: "a.mp4"), AttachmentLimits.maxVideoBytes)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "application/zip", name: "a.zip"), AttachmentLimits.maxFileBytes)
        XCTAssertNil(AttachmentLimits.problem(size: audioLimit, mime: "audio/mp4", name: "a.m4a"))
        XCTAssertEqual(AttachmentLimits.problem(size: audioLimit + 1, mime: "audio/mp4", name: "a.m4a"), "Larger than 500 MB")
        XCTAssertNil(AttachmentLimits.problem(size: AttachmentLimits.maxFileBytes, mime: "application/pdf", name: "a.pdf"))
        XCTAssertEqual(AttachmentLimits.problem(size: AttachmentLimits.maxFileBytes + 1, mime: "application/pdf", name: "a.pdf"), "Larger than 25 MB")
        XCTAssertEqual(AttachmentLimits.problem(size: 0, mime: "audio/mp4", name: "a.m4a"), "The file is empty")
        XCTAssertTrue(AttachmentLimits.uploadsFromDisk(mime: "audio/mp4", name: "a.m4a", size: 10))
        XCTAssertTrue(AttachmentLimits.uploadsFromDisk(mime: "application/zip", name: "a.zip", size: AttachmentLimits.maxFileBytes + 1))
        XCTAssertFalse(AttachmentLimits.uploadsFromDisk(mime: "application/pdf", name: "a.pdf", size: AttachmentLimits.maxFileBytes))

        var drafts = AttachmentDrafts()
        drafts.add(agentId: "rvn", name: "Meeting.m4a", mime: "audio/mp4", id: "long")
        drafts.add(agentId: "rvn", name: "Huge.m4a", mime: "audio/mp4", id: "huge")
        drafts.add(agentId: "rvn", name: "slides.key", mime: "application/octet-stream", id: "movie")
        XCTAssertTrue(drafts.prepared("long", name: "Meeting.m4a", mime: "audio/mp4", size: 400 * 1024 * 1024))
        XCTAssertEqual(drafts.draft("long")?.state, .uploading)
        XCTAssertEqual(drafts.draft("long")?.isAudio, true)
        XCTAssertFalse(drafts.prepared("huge", name: "Huge.m4a", mime: "audio/mp4", size: audioLimit + 1))
        XCTAssertEqual(drafts.draft("huge")?.error, "Larger than 500 MB")
        XCTAssertFalse(drafts.prepared("movie", name: "slides.key", mime: "application/octet-stream", size: 30 * 1024 * 1024))
        XCTAssertEqual(drafts.draft("movie")?.error, "Larger than 25 MB")
        XCTAssertEqual(drafts.draft("movie")?.isAudio, false)
    }

    func testDurationLabels() {
        XCTAssertEqual(AttachmentText.duration(0), "")
        XCTAssertEqual(AttachmentText.duration(-3), "")
        XCTAssertEqual(AttachmentText.duration(.nan), "")
        XCTAssertEqual(AttachmentText.duration(0.3), "1 s")
        XCTAssertEqual(AttachmentText.duration(45), "45 s")
        XCTAssertEqual(AttachmentText.duration(59.4), "59 s")
        XCTAssertEqual(AttachmentText.duration(59.6), "1 min")
        XCTAssertEqual(AttachmentText.duration(89), "1 min")
        XCTAssertEqual(AttachmentText.duration(90), "2 min")
        XCTAssertEqual(AttachmentText.duration(2830), "47 min")
        XCTAssertEqual(AttachmentText.duration(3569), "59 min")
        XCTAssertEqual(AttachmentText.duration(3570), "1 h")
        XCTAssertEqual(AttachmentText.duration(3600), "1 h")
        XCTAssertEqual(AttachmentText.duration(4320), "1 h 12 min")
        XCTAssertEqual(AttachmentText.duration(7260), "2 h 1 min")
    }

    func testAudioRowTexts() {
        let meeting = Attachment(id: "fa1", name: "Meeting.m4a", mime: "audio/mp4", size: 28 * 1024 * 1024, duration: 2830, transcript: AttachmentTranscript(state: .done, id: "ft1", words: 8912))
        XCTAssertEqual(AttachmentText.audioDetail(meeting), "47 min · 28 MB")
        XCTAssertEqual(AttachmentText.audioDetail(file("fa2", "short.m4a", "audio/mp4", size: 512_000)), "500 KB")
        XCTAssertEqual(AttachmentText.audioDetail(Attachment(id: "fa3", name: "a.m4a", mime: "audio/mp4", size: 300_000, transcript: AttachmentTranscript(state: .done, duration: 45))), "45 s · 293 KB")
        XCTAssertEqual(AttachmentText.count(0), "0")
        XCTAssertEqual(AttachmentText.count(999), "999")
        XCTAssertEqual(AttachmentText.count(8912), "8,912")
        XCTAssertEqual(AttachmentText.count(1_234_567), "1,234,567")
        XCTAssertEqual(AttachmentText.words(1), "1 word")
        XCTAssertEqual(AttachmentText.words(8912), "8,912 words")
        XCTAssertEqual(AttachmentText.transcript(AttachmentTranscript(state: .pending)), "Transcribing…")
        XCTAssertEqual(AttachmentText.transcript(AttachmentTranscript(state: .done)), "Transcript")
        XCTAssertEqual(AttachmentText.transcript(AttachmentTranscript(state: .failed)), "Transcript failed")
        XCTAssertEqual(AttachmentText.transcript(AttachmentTranscript(state: .skipped)), "Not transcribed")
        XCTAssertEqual(AttachmentText.transcriptDetail(AttachmentTranscript(state: .done, id: "ft1", words: 8912)), "8,912 words")
        XCTAssertNil(AttachmentText.transcriptDetail(AttachmentTranscript(state: .done, id: "ft1")))
        XCTAssertNil(AttachmentText.transcriptDetail(AttachmentTranscript(state: .pending, error: "x")))
        XCTAssertEqual(AttachmentText.transcriptDetail(AttachmentTranscript(state: .skipped, error: "Shorter than 5 seconds.")), "Shorter than 5 seconds.")
        XCTAssertEqual(AttachmentText.spoken(meeting), "Meeting.m4a, 47 min · 28 MB, Transcript, 8,912 words")
        XCTAssertEqual(AttachmentText.spoken(file("f1", "report.pdf", "application/pdf", size: 2048)), "report.pdf, 2 KB")
        XCTAssertEqual(AttachmentText.transcriptName(for: "Meeting.m4a"), "Meeting.transcript.md")
        XCTAssertEqual(AttachmentText.transcriptName(for: "Встреча 2.12.m4a"), "Встреча 2.12.transcript.md")
        XCTAssertEqual(AttachmentText.transcriptName(for: "noext"), "noext.transcript.md")
        XCTAssertEqual(AttachmentText.transcriptName(for: ".m4a"), ".m4a.transcript.md")
        XCTAssertEqual(AttachmentText.transcriptName(for: ""), "recording.transcript.md")
    }
}
