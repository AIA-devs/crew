import Foundation
import XCTest
@testable import CrewKit

final class FakeUploader: FileUploading, @unchecked Sendable {
    struct Call {
        let data: Data
        let url: URL
        let mime: String
        let progress: @Sendable (Double) -> Void
        var continuation: CheckedContinuation<Attachment, Error>?
        var cancelled = false
    }

    private let lock = NSLock()
    private var calls: [Call] = []

    var count: Int { lock.withLock { calls.count } }

    func call(_ index: Int) -> Call { lock.withLock { calls[index] } }

    func wasCancelled(_ index: Int) -> Bool { lock.withLock { calls[index].cancelled } }

    func report(_ index: Int, _ value: Double) {
        call(index).progress(value)
    }

    func succeed(_ index: Int, _ file: Attachment) {
        take(index)?.resume(returning: file)
    }

    func fail(_ index: Int, _ error: Error) {
        take(index)?.resume(throwing: error)
    }

    private func take(_ index: Int) -> CheckedContinuation<Attachment, Error>? {
        lock.withLock {
            let continuation = calls[index].continuation
            calls[index].continuation = nil
            return continuation
        }
    }

    func upload(_ data: Data, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        let slot = Slot()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Attachment, Error>) in
                lock.withLock {
                    slot.index = calls.count
                    calls.append(Call(data: data, url: url, mime: mime, progress: progress, continuation: continuation))
                }
            }
        } onCancel: {
            lock.withLock {
                if let index = slot.index { calls[index].cancelled = true }
            }
        }
    }

    private final class Slot: @unchecked Sendable {
        var index: Int?
    }
}

struct SomeTransportError: Error {}

final class AttachmentDraftTests: XCTestCase {
    let photo = Attachment(id: "f1", name: "IMG_0001.jpg", mime: "image/jpeg", size: 98, width: 10, height: 8)
    let pdf = Attachment(id: "f2", name: "report.pdf", mime: "application/pdf", size: 2048)

    func testRoomIsTenPerAgent() {
        var drafts = AttachmentDrafts()
        XCTAssertEqual(drafts.room(for: "rvn"), 10)
        for index in 0..<10 {
            XCTAssertNotNil(drafts.add(agentId: "rvn", name: "f\(index).txt", mime: "text/plain", id: "d\(index)"))
        }
        XCTAssertEqual(drafts.room(for: "rvn"), 0)
        XCTAssertNil(drafts.add(agentId: "rvn", name: "extra.txt", mime: "text/plain"))
        XCTAssertEqual(drafts.list(for: "rvn").map(\.id), (0..<10).map { "d\($0)" })
        XCTAssertEqual(drafts.room(for: "heartbit"), 10)
        let other = drafts.add(agentId: "heartbit", name: "a.png", mime: "image/png", size: 5, preview: Data([1]))
        XCTAssertEqual(other?.state, .preparing)
        XCTAssertEqual(other?.progress, 0)
        XCTAssertEqual(other?.preview, Data([1]))
        XCTAssertEqual(other?.isImage, true)
        XCTAssertEqual(other?.id.count, 24)
        drafts.remove("d3")
        XCTAssertEqual(drafts.room(for: "rvn"), 1)
        XCTAssertNil(drafts.add(agentId: "rvn", name: "dup.txt", mime: "text/plain", id: "d4"))
        XCTAssertNil(drafts.draft("d3"))
        drafts.setPreview("d4", Data([7]))
        XCTAssertEqual(drafts.draft("d4")?.preview, Data([7]))
    }

    func testPrepareRejectsEmptyAndTooLargeFiles() {
        var drafts = AttachmentDrafts()
        drafts.add(agentId: "rvn", name: "empty.txt", mime: "text/plain", id: "a")
        drafts.add(agentId: "rvn", name: "archive.zip", mime: "application/zip", id: "b")
        drafts.add(agentId: "rvn", name: "IMG.HEIC", mime: "image/heic", id: "c")
        XCTAssertFalse(drafts.prepared("a", name: "empty.txt", mime: "text/plain", size: 0))
        XCTAssertEqual(drafts.draft("a")?.state, .failed)
        XCTAssertEqual(drafts.draft("a")?.error, "The file is empty")
        XCTAssertFalse(drafts.prepared("b", name: "archive.zip", mime: "application/zip", size: AttachmentLimits.maxFileBytes + 1))
        XCTAssertEqual(drafts.draft("b")?.error, "Larger than 500 MB")
        XCTAssertEqual(drafts.draft("b")?.size, AttachmentLimits.maxFileBytes + 1)
        XCTAssertTrue(drafts.prepared("c", name: "IMG.jpg", mime: "image/jpeg", size: AttachmentLimits.maxFileBytes))
        let ready = drafts.draft("c")
        XCTAssertEqual(ready?.state, .uploading)
        XCTAssertEqual(ready?.name, "IMG.jpg")
        XCTAssertEqual(ready?.mime, "image/jpeg")
        XCTAssertEqual(ready?.size, AttachmentLimits.maxFileBytes)
        XCTAssertNil(ready?.error)
        XCTAssertFalse(drafts.prepared("missing", name: "x", mime: "x", size: 5))
    }

    func testProgressIsClampedAndOnlyWhileUploading() {
        var drafts = AttachmentDrafts()
        drafts.add(agentId: "rvn", name: "a.txt", mime: "text/plain", id: "a")
        drafts.progress("a", 0.5)
        XCTAssertEqual(drafts.draft("a")?.progress, 0)
        XCTAssertTrue(drafts.prepared("a", name: "a.txt", mime: "text/plain", size: 10))
        drafts.progress("a", 0.4)
        XCTAssertEqual(drafts.draft("a")?.progress, 0.4)
        drafts.progress("a", 1.7)
        XCTAssertEqual(drafts.draft("a")?.progress, 1)
        drafts.progress("a", -0.2)
        XCTAssertEqual(drafts.draft("a")?.progress, 0)
        drafts.failed("a", error: "No connection")
        drafts.progress("a", 0.9)
        XCTAssertEqual(drafts.draft("a")?.progress, 0)
    }

    func testReadinessRetryAndUpload() {
        var drafts = AttachmentDrafts()
        XCTAssertEqual(drafts.readiness(for: "rvn"), .empty)
        drafts.add(agentId: "rvn", name: "IMG_0001.HEIC", mime: "image/heic", id: "a")
        XCTAssertEqual(drafts.readiness(for: "rvn"), .uploading)
        XCTAssertTrue(drafts.prepared("a", name: "IMG_0001.jpg", mime: "image/jpeg", size: 100))
        XCTAssertEqual(drafts.readiness(for: "rvn"), .uploading)
        drafts.failed("a", error: "Upload failed (502)")
        XCTAssertEqual(drafts.readiness(for: "rvn"), .failed)
        XCTAssertEqual(drafts.draft("a")?.error, "Upload failed (502)")
        XCTAssertTrue(drafts.retry("a"))
        XCTAssertFalse(drafts.retry("a"))
        XCTAssertEqual(drafts.draft("a")?.state, .uploading)
        XCTAssertNil(drafts.draft("a")?.error)
        drafts.progress("a", 0.6)
        drafts.uploaded("a", file: photo)
        let done = drafts.draft("a")
        XCTAssertEqual(done?.state, .ready)
        XCTAssertEqual(done?.progress, 1)
        XCTAssertEqual(done?.file, photo)
        XCTAssertEqual(done?.size, 98)
        XCTAssertEqual(drafts.readiness(for: "rvn"), .ready([photo]))
        XCTAssertEqual(drafts.readiness(for: "heartbit"), .empty)
        drafts.add(agentId: "rvn", name: "b.pdf", mime: "application/pdf", id: "b")
        XCTAssertEqual(drafts.readiness(for: "rvn"), .uploading)
    }

    func testTakeReadyKeepsOrderAndLeavesTheRest() {
        var drafts = AttachmentDrafts()
        drafts.add(agentId: "rvn", name: "a.jpg", mime: "image/jpeg", id: "a")
        drafts.add(agentId: "rvn", name: "b.zip", mime: "application/zip", id: "b")
        drafts.add(agentId: "heartbit", name: "x.png", mime: "image/png", id: "x")
        drafts.add(agentId: "rvn", name: "c.pdf", mime: "application/pdf", id: "c")
        for id in ["a", "b", "x", "c"] { XCTAssertTrue(drafts.prepared(id, name: "n", mime: "m", size: 10)) }
        let other = Attachment(id: "f9", name: "x.png", mime: "image/png", size: 10)
        drafts.uploaded("a", file: photo)
        drafts.failed("b", error: "No connection")
        drafts.uploaded("x", file: other)
        drafts.uploaded("c", file: pdf)
        XCTAssertEqual(drafts.readiness(for: "rvn"), .failed)
        XCTAssertEqual(drafts.takeReady(agentId: "rvn"), [photo, pdf])
        XCTAssertEqual(drafts.list(for: "rvn").map(\.id), ["b"])
        XCTAssertEqual(drafts.readiness(for: "rvn"), .failed)
        XCTAssertEqual(drafts.readiness(for: "heartbit"), .ready([other]))
        XCTAssertEqual(drafts.takeReady(agentId: "rvn"), [])
    }

    @MainActor
    func testUploadReportsProgressAndBecomesReady() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "wss://box.tail.ts.net:8443/ws") })
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG_0001.HEIC", mime: "image/heic", preview: Data([9])))
        XCTAssertEqual(uploads.list(for: "rvn").map(\.state), [.preparing])
        XCTAssertEqual(uploads.readiness(for: "rvn"), .uploading)
        XCTAssertEqual(uploads.room(for: "rvn"), 9)
        uploads.setPreview(id, Data([8]))
        uploads.prepared(id, data: Data(repeating: 1, count: 100), name: "IMG_0001.jpg", mime: "image/jpeg")
        XCTAssertEqual(uploads.list(for: "rvn").first?.state, .uploading)
        XCTAssertEqual(uploads.list(for: "rvn").first?.preview, Data([8]))
        let started = await eventually { fake.count == 1 }
        XCTAssertTrue(started)
        let call = fake.call(0)
        XCTAssertEqual(call.url.absoluteString, "https://box.tail.ts.net:8443/api/files?agent=rvn&name=IMG_0001.jpg")
        XCTAssertEqual(call.mime, "image/jpeg")
        XCTAssertEqual(call.data.count, 100)
        fake.report(0, 0.4)
        let moved = await eventually { @MainActor in uploads.list(for: "rvn").first?.progress == 0.4 }
        XCTAssertTrue(moved)
        fake.succeed(0, photo)
        let ready = await eventually { @MainActor in uploads.list(for: "rvn").first?.state == .ready }
        XCTAssertTrue(ready)
        XCTAssertEqual(uploads.list(for: "rvn").first?.progress, 1)
        XCTAssertEqual(uploads.readiness(for: "rvn"), .ready([photo]))
        uploads.retry(id)
        XCTAssertEqual(fake.count, 1)
        XCTAssertEqual(uploads.take(agentId: "rvn"), [photo])
        XCTAssertEqual(uploads.readiness(for: "rvn"), .empty)
        XCTAssertEqual(uploads.room(for: "rvn"), 10)
    }

    @MainActor
    func testFailedUploadRetriesFromTheKeptBytes() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "ws://127.0.0.1:4810/ws") })
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "report.pdf", mime: "application/pdf"))
        uploads.prepared(id, data: Data(repeating: 2, count: 2048), name: "report.pdf", mime: "application/pdf")
        let first = await eventually { fake.count == 1 }
        XCTAssertTrue(first)
        fake.fail(0, UploadFailure.server("The file is larger than 500 MB."))
        let failed = await eventually { @MainActor in uploads.list(for: "rvn").first?.state == .failed }
        XCTAssertTrue(failed)
        XCTAssertEqual(uploads.list(for: "rvn").first?.error, "The file is larger than 500 MB.")
        XCTAssertEqual(uploads.readiness(for: "rvn"), .failed)

        uploads.retry(id)
        XCTAssertEqual(uploads.list(for: "rvn").first?.state, .uploading)
        let second = await eventually { fake.count == 2 }
        XCTAssertTrue(second)
        XCTAssertEqual(fake.call(1).data, Data(repeating: 2, count: 2048))
        fake.fail(1, SomeTransportError())
        let noConnection = await eventually { @MainActor in uploads.list(for: "rvn").first?.error == "No connection" }
        XCTAssertTrue(noConnection)

        uploads.retry(id)
        let third = await eventually { fake.count == 3 }
        XCTAssertTrue(third)
        fake.succeed(2, pdf)
        let ready = await eventually { @MainActor in uploads.readiness(for: "rvn") == .ready([self.pdf]) }
        XCTAssertTrue(ready)
    }

    @MainActor
    func testRemoveCancelsAndIgnoresTheLateResult() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "ws://127.0.0.1:4810/ws") })
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "a.jpg", mime: "image/jpeg"))
        let kept = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "b.pdf", mime: "application/pdf"))
        uploads.prepared(id, data: Data([1, 2, 3]), name: "a.jpg", mime: "image/jpeg")
        let started = await eventually { fake.count == 1 }
        XCTAssertTrue(started)
        uploads.remove(id)
        XCTAssertEqual(uploads.list(for: "rvn").map(\.id), [kept])
        let cancelled = await eventually { fake.wasCancelled(0) }
        XCTAssertTrue(cancelled)
        fake.report(0, 0.5)
        fake.succeed(0, photo)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(uploads.list(for: "rvn").map(\.id), [kept])
        XCTAssertEqual(uploads.list(for: "rvn").first?.state, .preparing)
        XCTAssertEqual(uploads.readiness(for: "rvn"), .uploading)
        uploads.retry(id)
        XCTAssertEqual(fake.count, 1)
    }

    func tempFile(_ bytes: Data, ext: String = "m4a") throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("crewkit-test-\(UUID().uuidString).\(ext)")
        try bytes.write(to: url)
        return url
    }

    @MainActor
    func testAudioUploadsFromDiskAndRemovesTheFileWhenDone() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "ws://127.0.0.1:4810/ws") })
        let recording = Attachment(id: "fa1", name: "Meeting.m4a", mime: "audio/mp4", size: 4096)
        let bytes = Data(repeating: 7, count: 4096)
        let path = try tempFile(bytes)
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "Meeting.m4a", mime: "audio/mp4"))
        uploads.prepared(id, file: path, name: "Meeting.m4a", mime: "audio/mp4")
        XCTAssertEqual(uploads.list(for: "rvn").first?.state, .uploading)
        XCTAssertEqual(uploads.list(for: "rvn").first?.size, 4096)
        let first = await eventually { fake.count == 1 }
        XCTAssertTrue(first)
        XCTAssertEqual(fake.call(0).data, bytes)
        XCTAssertEqual(fake.call(0).mime, "audio/mp4")
        XCTAssertEqual(fake.call(0).url.absoluteString, "http://127.0.0.1:4810/api/files?agent=rvn&name=Meeting.m4a")

        fake.fail(0, UploadFailure.noConnection)
        let failed = await eventually { @MainActor in uploads.list(for: "rvn").first?.state == .failed }
        XCTAssertTrue(failed)
        XCTAssertTrue(FileManager.default.fileExists(atPath: path.path))
        uploads.retry(id)
        let second = await eventually { fake.count == 2 }
        XCTAssertTrue(second)
        XCTAssertEqual(fake.call(1).data, bytes)
        fake.succeed(1, recording)
        let ready = await eventually { @MainActor in uploads.readiness(for: "rvn") == .ready([recording]) }
        XCTAssertTrue(ready)
        XCTAssertFalse(FileManager.default.fileExists(atPath: path.path))
        XCTAssertEqual(uploads.take(agentId: "rvn"), [recording])
    }

    @MainActor
    func testRemovedOrRefusedFilesAreDeleted() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "ws://127.0.0.1:4810/ws") })
        let kept = try tempFile(Data(repeating: 1, count: 10))
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "a.m4a", mime: "audio/mp4"))
        uploads.prepared(id, file: kept, name: "a.m4a", mime: "audio/mp4")
        let started = await eventually { fake.count == 1 }
        XCTAssertTrue(started)
        uploads.remove(id)
        XCTAssertFalse(FileManager.default.fileExists(atPath: kept.path))
        let cancelled = await eventually { fake.wasCancelled(0) }
        XCTAssertTrue(cancelled)
        fake.succeed(0, Attachment(id: "fa9", name: "a.m4a", mime: "audio/mp4", size: 10))

        let empty = try tempFile(Data())
        let emptyId = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "b.m4a", mime: "audio/mp4"))
        uploads.prepared(emptyId, file: empty, name: "b.m4a", mime: "audio/mp4")
        XCTAssertEqual(uploads.list(for: "rvn").first?.error, "The file is empty")
        XCTAssertFalse(FileManager.default.fileExists(atPath: empty.path))

        let late = try tempFile(Data([1, 2, 3]))
        uploads.prepared("gone", file: late, name: "c.m4a", mime: "audio/mp4")
        XCTAssertFalse(FileManager.default.fileExists(atPath: late.path))

        let missing = FileManager.default.temporaryDirectory.appendingPathComponent("crewkit-missing-\(UUID().uuidString).m4a")
        let missingId = try XCTUnwrap(uploads.begin(agentId: "heartbit", name: "d.m4a", mime: "audio/mp4"))
        uploads.prepared(missingId, file: missing, name: "d.m4a", mime: "audio/mp4")
        XCTAssertEqual(uploads.list(for: "heartbit").first?.error, "The file is empty")
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(fake.count, 1)
    }

    @MainActor
    func testNoServerAndBadFilesNeverUpload() async throws {
        let fake = FakeUploader()
        var socket: URL? = nil
        let uploads = AttachmentUploads(uploader: fake, socketURL: { socket })
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "a.png", mime: "image/png"))
        uploads.prepared(id, data: Data([1]), name: "a.png", mime: "image/png")
        XCTAssertEqual(uploads.list(for: "rvn").first?.state, .failed)
        XCTAssertEqual(uploads.list(for: "rvn").first?.error, "No server")
        XCTAssertEqual(fake.count, 0)

        socket = URL(string: "ws://127.0.0.1:4810/ws")
        uploads.retry(id)
        let started = await eventually { fake.count == 1 }
        XCTAssertTrue(started)
        fake.succeed(0, Attachment(id: "f7", name: "a.png", mime: "image/png", size: 1))

        let empty = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "empty.txt", mime: "text/plain"))
        uploads.prepared(empty, data: Data(), name: "empty.txt", mime: "text/plain")
        XCTAssertEqual(uploads.list(for: "rvn").last?.error, "The file is empty")
        uploads.retry(empty)
        XCTAssertEqual(uploads.list(for: "rvn").last?.state, .failed)

        let broken = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG.HEIC", mime: "image/heic"))
        uploads.prepareFailed(broken, error: "Couldn’t read the photo")
        XCTAssertEqual(uploads.list(for: "rvn").last?.error, "Couldn’t read the photo")
        uploads.retry(broken)
        XCTAssertEqual(uploads.list(for: "rvn").last?.state, .failed)
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(fake.count, 1)

        for index in 0..<7 {
            XCTAssertNotNil(uploads.begin(agentId: "rvn", name: "f\(index)", mime: "text/plain"))
        }
        XCTAssertEqual(uploads.room(for: "rvn"), 0)
        XCTAssertNil(uploads.begin(agentId: "rvn", name: "one-too-many", mime: "text/plain"))
    }
}
