import Foundation
import XCTest
@testable import CrewKit

final class SharingTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let server = URL(string: "wss://box.tail.ts.net:8443/ws")!
    let chat = ShareChat(id: "rvn", name: "Ворон")
    let taken = Attachment(id: "f1", name: "report.pdf", mime: "application/pdf", size: 6)
    var root: URL!
    var store: ShareStore!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("crewkit-share-\(UUID().uuidString)", isDirectory: true)
        store = ShareStore(root: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    func items(_ names: [String]) throws -> [ShareItem] {
        let folder = try store.makeStaging()
        return try names.map { name in
            let url = folder.appendingPathComponent(UUID().uuidString)
            try Data("bytes \(name)".utf8).write(to: url)
            return ShareItem(url: url, name: name, mime: "application/pdf", size: 6)
        }
    }

    func files(under folder: URL) -> [String] {
        (FileManager.default.enumerator(atPath: folder.path)?.allObjects as? [String] ?? []).sorted()
    }

    func reply(_ status: Int, _ body: String) -> ShareReply {
        ShareReply.parse(status: status, body: Data(body.utf8))
    }

    func testTheContextKeepsTheOrderNamesAndFiguresOfTheChatList() throws {
        var state = CrewState()
        XCTAssertNil(ShareContext(state: state, server: server, theme: "dark"))
        state.apply(try Fixture.frame("snapshot-v20.json"))
        let context = try XCTUnwrap(ShareContext(state: state, server: server, theme: "dark"))
        XCTAssertEqual(context.chats.map(\.id), state.chatList().rows.map(\.id))
        XCTAssertEqual(context.chats.map(\.name), state.chatList().rows.map(\.row.name))
        XCTAssertEqual(context.artURLs["rvn"]?.absoluteString, "https://box.tail.ts.net:8443/art/1/round-brown-tuft.png")
        store.setContext(context)
        XCTAssertEqual(store.context(), context)
        store.setContext(nil)
        XCTAssertNil(store.context())
    }

    func testSearchFindsAChatByNameOrProject() {
        let context = ShareContext(server: server, theme: "system", chats: [chat, ShareChat(id: "b", name: "Sparrow", project: "Résumés")])
        XCTAssertEqual(context.chats(matching: " ").map(\.id), ["rvn", "b"])
        XCTAssertEqual(context.chats(matching: "вор").map(\.id), ["rvn"])
        XCTAssertEqual(context.chats(matching: "resume").map(\.id), ["b"])
        XCTAssertEqual(context.chats(matching: "zzz"), [])
    }

    func testACommittedShareIsReadBackWithItsFilesAndLeavesNothingWhenRemoved() throws {
        let list = try items(["report.pdf", "Фото 1.JPG", "noext"])
        let package = try XCTUnwrap(store.commit(server: server, chat: chat, text: "глянь", items: list, now: now).first)
        XCTAssertEqual(package.files.map(\.stored), ["file-0.pdf", "file-1.jpg", "file-2"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: list[0].url.path))
        let entry = try XCTUnwrap(ShareStore(root: root).entries().first)
        XCTAssertEqual(entry.package, package)
        XCTAssertNil(entry.error)
        XCTAssertEqual(entry.attachments.map(\.name), ["report.pdf", "Фото 1.JPG", "noext"])
        let first = try XCTUnwrap(store.file(id: entry.attachments[0].id))
        XCTAssertEqual(try String(contentsOf: first, encoding: .utf8), "bytes report.pdf")
        XCTAssertNil(store.file(id: "f0123456789"))
        XCTAssertNil(store.file(id: ShareFileID.make(package.id, part: 7)))
        let item = entry.outboxItem
        XCTAssertEqual(item.clientId, package.id)
        XCTAssertEqual(item.status, .queued)
        XCTAssertEqual(item.text, "глянь")
        store.remove(package.id)
        XCTAssertEqual(store.entries(), [])
        XCTAssertEqual(files(under: store.shares), [])
    }

    func testMoreThanTenFilesBecomeSeveralMessagesWithTheWordsInTheFirst() throws {
        let packages = try store.commit(server: server, chat: chat, text: "all", items: items((1...23).map { "\($0).pdf" }), now: now)
        XCTAssertEqual(packages.map(\.files.count), [10, 10, 3])
        XCTAssertEqual(packages.map(\.text), ["all", "", ""])
        XCTAssertEqual(store.entries().flatMap { $0.package.files.map(\.name) }, (1...23).map { "\($0).pdf" })
        XCTAssertEqual(Set(packages.map(\.id)).count, 3)
        XCTAssertEqual(try store.commit(server: server, chat: chat, text: "https://a.b", items: [], now: now).map(\.files.count), [0])
    }

    func testAShareThatWasNotCommittedIsNotShownAndGoesAwayAfterADay() throws {
        let staged = try items(["a.pdf"])
        let open = store.shares.appendingPathComponent(".half", isDirectory: true)
        try FileManager.default.createDirectory(at: open, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: open.appendingPathComponent("file-0.pdf"))
        XCTAssertEqual(store.entries(), [])
        store.clean(now: Date())
        XCTAssertTrue(FileManager.default.fileExists(atPath: staged[0].url.path))
        let kept = try XCTUnwrap(store.commit(server: server, chat: chat, text: "x", items: [], now: now).first)
        store.clean(now: Date().addingTimeInterval(ShareStore.stagingLife + 60))
        XCTAssertFalse(FileManager.default.fileExists(atPath: staged[0].url.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: open.path))
        XCTAssertEqual(store.entries().map(\.id), [kept.id])
    }

    func testUploadedPartsAndErrorsAreKeptAndARenewedShareStartsAfresh() throws {
        let package = try XCTUnwrap(store.commit(server: server, chat: chat, text: "x", items: items(["a.pdf", "b.pdf"]), now: now).first)
        store.setUploaded(package.id, part: 1, file: taken)
        store.setError(package.id, "No such agent.")
        store.setNoted(package.id)
        var entry = try XCTUnwrap(store.entry(package.id))
        XCTAssertEqual(entry.uploaded, [1: taken])
        XCTAssertEqual(entry.error, "No such agent.")
        XCTAssertTrue(entry.noted)
        XCTAssertTrue(entry.outboxItem.failed)
        XCTAssertEqual(entry.outboxItem.error, "No such agent.")
        entry = try XCTUnwrap(store.renew(package.id))
        XCTAssertNotEqual(entry.id, package.id)
        XCTAssertEqual(entry.package.files, package.files)
        XCTAssertEqual(entry.uploaded, [:])
        XCTAssertNil(entry.error)
        XCTAssertEqual(store.entries().map(\.id), [entry.id])
        let body = try XCTUnwrap(ShareEndpoint.body(entry.package))
        XCTAssertEqual(jsonObject(String(decoding: body, as: UTF8.self))["id"] as? String, entry.id)
        store.setUploaded(package.id, part: 0, file: taken)
        store.setError(package.id, "late")
        XCTAssertEqual(store.entries().map(\.id), [entry.id])
    }

    func testRequestsNameTheSharePartAndMessage() throws {
        let package = SharePackage(id: "0123456789ab", server: server, agentId: "claude workers", agentName: "К", text: "глянь", createdAt: now, files: [ShareFile(name: "a&b.pdf", mime: "application/pdf", size: 1, stored: "file-0.pdf")])
        XCTAssertEqual(ShareEndpoint.upload(package: package, part: 0)?.absoluteString, "https://box.tail.ts.net:8443/api/files?agent=claude%20workers&name=a%26b.pdf&share=0123456789ab&part=0")
        XCTAssertNil(ShareEndpoint.upload(package: package, part: 1))
        XCTAssertEqual(ShareEndpoint.message(socket: server)?.absoluteString, "https://box.tail.ts.net:8443/api/share")
        XCTAssertEqual(ShareEndpoint.status(socket: server, id: package.id)?.absoluteString, "https://box.tail.ts.net:8443/api/share?id=0123456789ab")
        let body = jsonObject(String(decoding: try XCTUnwrap(ShareEndpoint.body(package)), as: UTF8.self))
        XCTAssertEqual(body["agentId"] as? String, "claude workers")
        XCTAssertEqual(body["text"] as? String, "глянь")
        XCTAssertEqual(body["files"] as? Int, 1)
    }

    func testAnswersOfNewAndOlderServers() {
        let file = #"{"id":"f1","name":"report.pdf","mime":"application/pdf","size":6}"#
        XCTAssertEqual(reply(200, #"{"ok":true,"share":{"state":"waiting","files":{"0":\#(file)}}}"#), .share(ShareStatus(state: .waiting, files: [0: taken])))
        XCTAssertEqual(reply(200, #"{"ok":true,"file":\#(file),"share":{"state":"sent","files":{}}}"#), .share(ShareStatus(state: .sent)))
        XCTAssertEqual(reply(200, #"{"ok":true,"file":\#(file)}"#), .older)
        XCTAssertEqual(reply(404, #"{"ok":false,"error":"not found"}"#), .older)
        XCTAssertEqual(reply(413, #"{"ok":false,"error":"The file is larger than 25 MB."}"#), .refused("The file is larger than 25 MB."))
        XCTAssertEqual(reply(507, #"{"ok":false,"error":"No room."}"#), .refused("No room."))
        XCTAssertEqual(reply(500, #"{"ok":false,"error":"internal error"}"#), .trouble)
        XCTAssertEqual(reply(404, "<html>nothing here</html>"), .trouble)
        XCTAssertEqual(reply(502, "<html>Bad gateway</html>"), .trouble)
        XCTAssertEqual(reply(0, ""), .trouble)
    }

    func testTheNextStepUploadsOnlyWhatIsMissingAndNeverSendsTwice() throws {
        let package = try XCTUnwrap(store.commit(server: server, chat: chat, text: "x", items: items(["a.pdf", "b.pdf"]), now: now).first)
        var entry = ShareEntry(package: package)
        XCTAssertEqual(entry.step(.share(ShareStatus(state: .unknown))), .submit(parts: [0, 1], message: true))
        XCTAssertEqual(entry.step(.share(ShareStatus(state: .waiting, files: [0: taken]))), .submit(parts: [1], message: true))
        XCTAssertEqual(entry.step(.share(ShareStatus(state: .sent))), .finished)
        XCTAssertEqual(entry.step(.share(ShareStatus(state: .failed, error: "No such agent."))), .failed("No such agent."))
        XCTAssertEqual(entry.step(.refused("No room.")), .failed("No room."))
        XCTAssertEqual(entry.step(.trouble), .later)
        XCTAssertEqual(entry.step(.older), .submit(parts: [0, 1], message: false))
        entry.uploaded = [0: taken]
        XCTAssertEqual(entry.step(.older), .submit(parts: [1], message: false))
        entry.uploaded[1] = Attachment(id: "f2", name: "b.pdf", mime: "application/pdf", size: 6)
        XCTAssertEqual(entry.step(.older), .handOver([taken, Attachment(id: "f2", name: "b.pdf", mime: "application/pdf", size: 6)]))
    }

    func testTheAnswersOfAllPartsTogether() {
        let sent = ShareReply.share(ShareStatus(state: .sent))
        let waiting = ShareReply.share(ShareStatus(state: .waiting))
        XCTAssertEqual(ShareReply.settled([waiting, .trouble, sent]), sent)
        XCTAssertEqual(ShareReply.settled([.refused("a"), sent]), sent)
        XCTAssertEqual(ShareReply.settled([waiting, .refused("a"), .refused("b")]), .refused("a"))
        XCTAssertNil(ShareReply.settled([waiting, .older, .trouble]))
        XCTAssertNil(ShareReply.settled([]))
    }

    func testRetriesGrowRarerAndStopAfterADay() {
        XCTAssertEqual(ShareRetry.delay(age: 0), 60)
        XCTAssertEqual(ShareRetry.delay(age: 1200), 300)
        XCTAssertEqual(ShareRetry.delay(age: 7200), 1800)
        XCTAssertNil(ShareRetry.delay(age: ShareRetry.life))
    }

    func testWordsLinksAndSelectedText() {
        XCTAssertEqual(ShareText.link("https://a.b/c", title: "An article "), "An article\nhttps://a.b/c")
        XCTAssertEqual(ShareText.link("https://a.b/c", title: "a.b"), "https://a.b/c")
        XCTAssertEqual(ShareText.link("https://a.b/c", title: nil), "https://a.b/c")
        XCTAssertEqual(ShareText.message(words: " прочитай ", shared: ["quote https://a.b", "https://a.b", " "]), "прочитай\n\nquote https://a.b")
        XCTAssertEqual(ShareText.message(words: "", shared: ["https://a.b"]), "https://a.b")
        XCTAssertEqual(ShareText.message(words: " ", shared: []), "")
    }

    func testFileNames() {
        XCTAssertEqual(ShareText.fileName(suggested: "Report", file: "x.pdf", ext: "pdf"), "Report.pdf")
        XCTAssertEqual(ShareText.fileName(suggested: "Report.PDF", file: "x.pdf", ext: "pdf"), "Report.PDF")
        XCTAssertEqual(ShareText.fileName(suggested: "v1.2 notes", file: "x.txt", ext: "txt"), "v1.2 notes.txt")
        XCTAssertEqual(ShareText.fileName(suggested: nil, file: "IMG_1.HEIC", ext: "jpeg"), "IMG_1.HEIC")
        XCTAssertEqual(ShareText.fileName(suggested: " a/b ", file: "x", ext: nil), "a-b")
        XCTAssertEqual(ShareText.fileName(suggested: "", file: "", ext: "png"), "file.png")
    }
}
