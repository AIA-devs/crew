import Foundation
import XCTest
@testable import CrewKit

final class ChangeCounter: @unchecked Sendable {
    var value = 0
}

final class DraftsTests: XCTestCase {
    let start = Date(timeIntervalSince1970: 1_800_000_000)
    let photo = Attachment(id: "f1", name: "IMG_0001.jpg", mime: "image/jpeg", size: 98, width: 10, height: 8)
    let pdf = Attachment(id: "f2", name: "report.pdf", mime: "application/pdf", size: 2048)
    var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("crewkit-drafts-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    func quoted() -> Message {
        Message(id: 9, agentId: "rvn", role: .agent, kind: .text, body: ["text": "План релиза на завтра"], createdAt: "")
    }

    func testCollectKeepsTheTextReplyAndUploadedFilesOfEachChatAndUnackedTexts() throws {
        var texts = ComposerDrafts()
        texts.set("длинное сообщение", for: "rvn")
        texts.set("", for: "heartbit")
        var replies = ReplyTargets()
        replies.set(quoted())
        replies.set(Message(id: 70, agentId: "recapp", role: .andrei, kind: .text, body: ["text": "мой"], createdAt: ""))
        var uploads = AttachmentDrafts()
        uploads.add(agentId: "rvn", name: "IMG_0001.jpg", mime: "image/jpeg", preview: Data([7]), id: "ready")
        _ = uploads.prepared("ready", name: "IMG_0001.jpg", mime: "image/jpeg", size: 98)
        uploads.uploaded("ready", file: photo, now: start)
        uploads.add(agentId: "rvn", name: "loop.gif", mime: "image/gif", preview: Data(count: DraftFile.previewLimit + 1), id: "animated")
        _ = uploads.prepared("animated", name: "loop.gif", mime: "image/gif", size: 5000)
        uploads.uploaded("animated", file: pdf, now: start)
        uploads.add(agentId: "rvn", name: "big.mov", mime: "video/quicktime", id: "going")
        _ = uploads.prepared("going", name: "big.mov", mime: "video/quicktime", size: 10)
        uploads.add(agentId: "heartbit", name: "x.txt", mime: "text/plain", id: "broken")
        uploads.failed("broken", error: "No connection")
        var outbox = Outbox()
        let waiting = outbox.addText(agentId: "rvn", text: "ушло без ответа", replyTo: ReplyRef.of(quoted()), attachments: [pdf], now: start)
        let delivered = outbox.addText(agentId: "rvn", text: "дошло", now: start)
        outbox.markSent([waiting.clientId, delivered.clientId], now: start)
        outbox.ack(clientId: delivered.clientId, error: nil, answered: false, now: start)
        outbox.tick(now: start.addingTimeInterval(60))
        outbox.addVoice(agentId: "rvn", mime: "audio/mp4", data: Data([1]), questionId: nil, now: start)
        outbox.addAnswer(agentId: "rvn", questionId: "q1", value: "да", now: start)

        let drafts = ServerDrafts.collect(texts: texts, replies: replies, uploads: uploads, outbox: outbox.items)

        XCTAssertEqual(Set(drafts.chats.keys), ["rvn", "recapp"])
        let rvn = try XCTUnwrap(drafts.chats["rvn"])
        XCTAssertEqual(rvn.text, "длинное сообщение")
        XCTAssertEqual(rvn.reply?.id, 9)
        XCTAssertEqual(rvn.files, [DraftFile(file: photo, preview: Data([7]), readyAt: start), DraftFile(file: pdf, preview: nil, readyAt: start)])
        XCTAssertEqual(drafts.chats["recapp"], ChatDraft(reply: ReplyRef(id: 70, role: .andrei, text: "мой")))
        XCTAssertEqual(drafts.pending.count, 1)
        let pending = try XCTUnwrap(drafts.pending.first)
        XCTAssertEqual(pending.clientId, waiting.clientId)
        XCTAssertEqual(pending.text, "ушло без ответа")
        XCTAssertEqual(pending.replyToId, 9)
        XCTAssertEqual(pending.reply?.id, 9)
        XCTAssertEqual(pending.attachments, [pdf])
        XCTAssertEqual(pending.createdAt, start)
        XCTAssertTrue(pending.failed)
        let typed = PendingSend(clientId: "typed-1", agentId: "heartbit", text: "только что отправил", createdAt: start)
        let early = ServerDrafts.collect(texts: texts, replies: replies, uploads: uploads, outbox: outbox.items, sending: [typed, PendingSend(clientId: waiting.clientId, agentId: "rvn", text: "ушло без ответа", createdAt: start), PendingSend(clientId: delivered.clientId, agentId: "rvn", text: "дошло", createdAt: start)])
        XCTAssertEqual(early.pending.map(\.clientId), [waiting.clientId, "typed-1"])
        XCTAssertTrue(ServerDrafts.collect(texts: ComposerDrafts(), replies: ReplyTargets(), uploads: AttachmentDrafts(), outbox: []).isEmpty)
    }

    func testAnUploadedVideoComesBackWithItsPosterAndLength() throws {
        let clip = Attachment(id: "fv1", name: "clip.mp4", mime: "video/mp4", size: 79_987, width: 480, height: 270, duration: 4, poster: true)
        var uploads = AttachmentDrafts()
        uploads.add(agentId: "rvn", name: "clip.mp4", mime: "video/mp4", preview: Data([0xFF, 0xD8]), id: "v")
        uploads.setDuration("v", 4)
        uploads.compressing("v", 0.5)
        XCTAssertTrue(ServerDrafts.collect(texts: ComposerDrafts(), replies: ReplyTargets(), uploads: uploads, outbox: []).isEmpty)
        _ = uploads.prepared("v", name: "clip.mp4", mime: "video/mp4", size: 79_987)
        uploads.uploaded("v", file: clip, now: start)
        let drafts = ServerDrafts.collect(texts: ComposerDrafts(), replies: ReplyTargets(), uploads: uploads, outbox: [])
        let store = DraftStore(directory: directory)
        store.save(SavedDrafts(servers: ["wss://a/ws": drafts]))
        let files = try XCTUnwrap(store.load().drafts(for: "wss://a/ws").restorable(now: start).chats["rvn"]?.files)
        var again = AttachmentDrafts()
        let back = try XCTUnwrap(again.restore(agentId: "rvn", files: files).first)
        XCTAssertEqual(back.file, clip)
        XCTAssertEqual(back.duration, 4)
        XCTAssertEqual(back.preview, Data([0xFF, 0xD8]))
        XCTAssertTrue(back.isVideo)
    }

    func testTheStoreKeepsEachServerApartAndRemovesTheFileWhenNothingIsLeft() throws {
        let store = DraftStore(directory: directory.appendingPathComponent("nested", isDirectory: true))
        XCTAssertEqual(store.load(), SavedDrafts())
        let work = ServerDrafts(chats: ["rvn": ChatDraft(text: "черновик\nв две строки", reply: ReplyRef.of(quoted()), files: [DraftFile(file: photo, preview: Data([1, 2]), readyAt: start)])], pending: [PendingSend(clientId: "c1", agentId: "rvn", text: "не дошло", replyToId: 9, attachments: [pdf], createdAt: start, failed: true, error: "An attachment wasn’t found. Attach it again.")])
        let home = ServerDrafts(chats: ["heartbit": ChatDraft(text: "дома")])
        var saved = SavedDrafts()
        saved.set(work, for: "wss://work/ws")
        saved.set(home, for: "wss://home/ws")
        store.save(saved)

        let loaded = DraftStore(url: store.url).load()
        XCTAssertEqual(loaded, saved)
        XCTAssertEqual(loaded.drafts(for: "wss://work/ws"), work)
        XCTAssertEqual(loaded.drafts(for: "wss://home/ws"), home)
        XCTAssertEqual(loaded.drafts(for: "wss://elsewhere/ws"), ServerDrafts())

        saved.set(ServerDrafts(), for: "wss://home/ws")
        store.saveLater(saved)
        XCTAssertEqual(store.load().servers.keys.sorted(), ["wss://work/ws"])
        saved.set(ServerDrafts(), for: "wss://work/ws")
        store.save(saved)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.url.path))
        XCTAssertEqual(store.load(), SavedDrafts())

        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let broken = DraftStore(directory: directory)
        try Data("{not json".utf8).write(to: broken.url)
        XCTAssertEqual(broken.load(), SavedDrafts())
        try Data(#"{"version":99,"servers":{}}"#.utf8).write(to: broken.url)
        XCTAssertEqual(broken.load(), SavedDrafts())
    }

    func testRestoreBringsBackTextReplyAndFilesButNoUploadOlderThanSixDays() throws {
        let fresh = DraftFile(file: photo, preview: Data([3]), readyAt: start.addingTimeInterval(-5 * 24 * 3600))
        let stale = DraftFile(file: pdf, readyAt: start.addingTimeInterval(-6 * 24 * 3600 - 1))
        let saved = ServerDrafts(chats: [
            "rvn": ChatDraft(text: "текст", reply: ReplyRef.of(quoted()), files: [fresh, stale]),
            "heartbit": ChatDraft(files: [stale]),
        ])
        let restored = saved.restorable(now: start)
        XCTAssertEqual(restored.chats.keys.sorted(), ["rvn"])
        XCTAssertEqual(restored.chats["rvn"]?.files, [fresh])

        let texts = ComposerDrafts(restored.chats)
        XCTAssertEqual(texts.text(for: "rvn"), "текст")
        XCTAssertEqual(texts.text(for: "heartbit"), "")

        var replies = ReplyTargets()
        replies.restore(try XCTUnwrap(restored.chats["rvn"]?.reply), agentId: "rvn")
        XCTAssertEqual(replies.reply(for: "rvn")?.id, 9)
        XCTAssertNil(replies.request(for: "rvn"))
        replies.clearAll()
        XCTAssertNil(replies.reply(for: "rvn"))

        var uploads = AttachmentDrafts()
        for index in 0..<8 {
            uploads.add(agentId: "rvn", name: "f\(index).txt", mime: "text/plain", id: "d\(index)")
        }
        let added = uploads.restore(agentId: "rvn", files: [fresh, DraftFile(file: pdf, readyAt: start), DraftFile(file: Attachment(id: "f3", name: "c.txt", mime: "text/plain", size: 1), readyAt: start)])
        XCTAssertEqual(added.map(\.file), [photo, pdf])
        XCTAssertEqual(uploads.room(for: "rvn"), 0)
        let back = try XCTUnwrap(uploads.list(for: "rvn").first { $0.file == photo })
        XCTAssertEqual(back.state, .ready)
        XCTAssertEqual(back.name, "IMG_0001.jpg")
        XCTAssertEqual(back.mime, "image/jpeg")
        XCTAssertEqual(back.size, 98)
        XCTAssertEqual(back.preview, Data([3]))
        XCTAssertEqual(back.readyAt, fresh.readyAt)
        XCTAssertTrue(uploads.restore(agentId: "heartbit", files: [fresh, fresh]).count == 1)
        uploads.removeAll()
        XCTAssertTrue(uploads.all.isEmpty)
    }

    func testARestoredSendGoesAgainWithItsClientIdAndIsNotDoubled() throws {
        let sends = [
            PendingSend(clientId: "c1", agentId: "rvn", text: "первое", replyToId: 9, reply: ReplyRef.of(quoted()), attachments: [photo, pdf], createdAt: start),
            PendingSend(clientId: "c2", agentId: "heartbit", text: "второе", createdAt: start.addingTimeInterval(1), failed: true, error: "An attachment wasn’t found. Attach it again."),
        ]
        var outbox = Outbox()
        let earlier = outbox.addText(agentId: "rvn", text: "живое", now: start)
        outbox.restore(sends)
        outbox.restore(sends)
        XCTAssertEqual(outbox.items.map(\.clientId), [earlier.clientId, "c1", "c2"])
        let first = try XCTUnwrap(outbox.item("c1"))
        XCTAssertEqual(first.status, .queued)
        XCTAssertEqual(first.kind, .text)
        XCTAssertEqual(first.frame, .send(agentId: "rvn", text: "первое", clientId: "c1", replyTo: 9, attachments: ["f1", "f2"]))
        XCTAssertEqual(first.replyTo?.id, 9)
        XCTAssertEqual(first.attachments, [photo, pdf])
        XCTAssertEqual(first.createdAt, start)
        let second = try XCTUnwrap(outbox.item("c2"))
        XCTAssertEqual(second.status, .notDelivered)
        XCTAssertEqual(second.error, "An attachment wasn’t found. Attach it again.")
        XCTAssertEqual(outbox.items.compactMap(PendingSend.init), [PendingSend(clientId: earlier.clientId, agentId: "rvn", text: "живое", createdAt: start)] + sends)
        XCTAssertEqual(outbox.prepareResend(now: start).map(\.clientId), [earlier.clientId, "c1", "c2"])

        outbox.markSent(["c1"], now: start)
        outbox.ack(clientId: "c1", error: nil, answered: false, now: start)
        outbox.addVoice(agentId: "rvn", mime: "audio/mp4", data: Data([1]), questionId: nil, now: start)
        outbox.dropPendingTexts()
        XCTAssertEqual(outbox.items.map(\.kind), [.text, .voice])
        XCTAssertEqual(outbox.items.first?.clientId, "c1")
    }

    func testARestoredSendIsResentOnConnectAndSettledByTheMessage() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { transport in
            transport.deliver(text: snapshot)
        }
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let pending = PendingSend(clientId: "kept-1", agentId: "rvn", text: "набрал до краша", replyToId: 9, attachments: [photo], createdAt: start)
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, pending: [pending], factory: { pool.make($0) })
        let queued = await connection.outbox.item("kept-1")?.status
        XCTAssertEqual(queued, .queued)
        await connection.start()
        let sent = await eventually { pool.transports.first?.sentTexts.contains { jsonObject($0)["clientId"] as? String == "kept-1" } ?? false }
        XCTAssertTrue(sent)
        let frame = try XCTUnwrap(pool.transports.first?.sentTexts.first { jsonObject($0)["clientId"] as? String == "kept-1" })
        XCTAssertEqual(jsonObject(frame)["t"] as? String, "send")
        XCTAssertEqual(jsonObject(frame)["text"] as? String, "набрал до краша")
        XCTAssertEqual(jsonObject(frame)["replyTo"] as? Int, 9)
        XCTAssertEqual(jsonObject(frame)["attachments"] as? [String], ["f1"])
        pool.transports.first?.deliver(text: #"{"t":"message","message":{"id":51,"agentId":"rvn","role":"andrei","kind":"text","body":{"text":"набрал до краша","via":"text","clientId":"kept-1"},"createdAt":"2026-12-01T10:00:00.000Z"}}"#)
        let settled = await eventually { await connection.outbox.item("kept-1") == nil }
        XCTAssertTrue(settled)
        await connection.stop()
    }

    func testSwitchingServersSwapsTheUnsentTexts() async throws {
        let connection = CrewConnection(url: URL(string: "ws://work/ws")!, pending: [PendingSend(clientId: "work-1", agentId: "rvn", text: "на работу", createdAt: start)])
        let voice = await connection.sendVoice(agentId: "rvn", mime: "audio/mp4", data: Data([1]))
        await connection.setURL(URL(string: "ws://home/ws")!, pending: [PendingSend(clientId: "home-1", agentId: "heartbit", text: "домой", createdAt: start)])
        let ids = await connection.outbox.items.map(\.clientId)
        XCTAssertEqual(ids, [voice, "home-1"])
        await connection.setURL(URL(string: "ws://other/ws")!)
        let kept = await connection.outbox.items.map(\.clientId)
        XCTAssertEqual(kept, [voice, "home-1"])
        await connection.stop()
    }

    @MainActor
    func testUploadsReportChangesAndGiveBackRestoredFiles() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "wss://box.tail.ts.net:8443/ws") })
        let counter = ChangeCounter()
        uploads.onChange = { counter.value += 1 }
        uploads.restore(["rvn": ChatDraft(text: "x", files: [DraftFile(file: pdf, readyAt: start)]), "heartbit": ChatDraft(text: "y")])
        XCTAssertEqual(counter.value, 0)
        XCTAssertEqual(uploads.readiness(for: "rvn"), .ready([pdf]))
        XCTAssertEqual(uploads.readiness(for: "heartbit"), .empty)
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG_0001.jpg", mime: "image/jpeg"))
        uploads.prepared(id, data: Data(repeating: 1, count: 100), name: "IMG_0001.jpg", mime: "image/jpeg")
        let started = await eventually { fake.count == 1 }
        XCTAssertTrue(started)
        fake.report(0, 0.5)
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(counter.value, 0)
        fake.succeed(0, photo)
        let ready = await eventually { @MainActor in counter.value == 1 }
        XCTAssertTrue(ready)
        let readyAt = try XCTUnwrap(uploads.list(for: "rvn").last?.readyAt)
        XCTAssertLessThan(abs(readyAt.timeIntervalSinceNow), 10)
        XCTAssertEqual(uploads.take(agentId: "rvn"), [pdf, photo])
        XCTAssertEqual(counter.value, 2)
        uploads.restore(["rvn": ChatDraft(files: [DraftFile(file: pdf, readyAt: start)])])
        let second = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "b.jpg", mime: "image/jpeg"))
        uploads.prepared(second, data: Data(repeating: 2, count: 10), name: "b.jpg", mime: "image/jpeg")
        let again = await eventually { fake.count == 2 }
        XCTAssertTrue(again)
        uploads.removeAll()
        let cancelled = await eventually { fake.wasCancelled(1) }
        XCTAssertTrue(cancelled)
        XCTAssertEqual(uploads.readiness(for: "rvn"), .empty)
        uploads.remove(second)
        XCTAssertEqual(counter.value, 3)
    }
}
