import Foundation
import XCTest
@testable import CrewKit

final class VideoAttachmentTests: XCTestCase {
    func video(_ id: String = "fv1", _ name: String = "clip.mp4", mime: String = "video/mp4", size: Int = 79_987, width: Int? = 480, height: Int? = 270, duration: Double? = 4, poster: Bool = false) -> Attachment {
        Attachment(id: id, name: name, mime: mime, size: size, width: width, height: height, duration: duration, poster: poster)
    }

    func testVideosAreKnownByTypeOrExtensionAndAudioWins() {
        XCTAssertTrue(VideoFiles.isVideo(mime: "video/mp4", name: "clip.mp4"))
        XCTAssertTrue(VideoFiles.isVideo(mime: "VIDEO/QuickTime", name: "IMG_0001"))
        XCTAssertTrue(VideoFiles.isVideo(mime: "application/octet-stream", name: "Screen Recording.MOV"))
        for ext in ["mp4", "mov", "m4v", "webm", "mkv", "avi", "3gp"] {
            XCTAssertTrue(VideoFiles.isVideo(mime: "", name: "a.\(ext)"), ext)
        }
        XCTAssertFalse(VideoFiles.isVideo(mime: "application/octet-stream", name: "notes.txt"))
        XCTAssertFalse(VideoFiles.isVideo(mime: "image/gif", name: "loop.gif"))
        XCTAssertFalse(VideoFiles.isVideo(mime: "audio/mp4", name: "voice.mp4"))
        XCTAssertFalse(VideoFiles.isVideo(mime: "video/mp4", name: "Meeting.m4a"))
        XCTAssertFalse(VideoFiles.isVideo(mime: "audio/webm", name: "a.webm"))
        XCTAssertFalse(VideoFiles.isVideo(mime: "", name: ".mp4"))

        XCTAssertEqual(VideoFiles.mime(forName: "clip.MP4"), "video/mp4")
        XCTAssertEqual(VideoFiles.mime(forName: "IMG_0001.mov"), "video/quicktime")
        XCTAssertEqual(VideoFiles.mime(forName: "a.m4v"), "video/x-m4v")
        XCTAssertEqual(VideoFiles.mime(forName: "a.webm"), "video/webm")
        XCTAssertEqual(VideoFiles.mime(forName: "a.mkv"), "video/x-matroska")
        XCTAssertEqual(VideoFiles.mime(forName: "a.avi"), "video/x-msvideo")
        XCTAssertEqual(VideoFiles.mime(forName: "a.3gp"), "video/3gpp")
        XCTAssertNil(VideoFiles.mime(forName: "a.png"))

        XCTAssertTrue(VideoFiles.isPlayable(mime: "video/mp4", name: "clip.mp4"))
        XCTAssertTrue(VideoFiles.isPlayable(mime: "video/quicktime", name: "IMG_0001"))
        XCTAssertTrue(VideoFiles.isPlayable(mime: "application/octet-stream", name: "a.m4v"))
        XCTAssertFalse(VideoFiles.isPlayable(mime: "video/webm", name: "a.webm"))
        XCTAssertFalse(VideoFiles.isPlayable(mime: "video/mp4", name: "a.mkv"))
        XCTAssertFalse(VideoFiles.isPlayable(mime: "video/x-msvideo", name: "a"))
        XCTAssertFalse(VideoFiles.isPlayable(mime: "audio/mp4", name: "a.mp4"))
    }

    func testAttachmentCarriesThePosterFlag() throws {
        let json: JSONValue = ["id": "fv1", "name": "clip.mp4", "mime": "video/mp4", "size": 79987, "width": 480, "height": 270, "duration": 4.0, "poster": true]
        let decoded = try XCTUnwrap(Attachment(json: json))
        XCTAssertEqual(decoded, video(poster: true))
        XCTAssertTrue(decoded.isVideo)
        XCTAssertTrue(decoded.isPlayableVideo)
        XCTAssertFalse(decoded.isImage)
        XCTAssertFalse(decoded.isInlineImage)
        XCTAssertFalse(decoded.isAudio)
        XCTAssertEqual(decoded.videoDuration, 4)
        XCTAssertEqual(decoded.videoRatio, 480.0 / 270.0, accuracy: 0.0001)

        XCTAssertFalse(try XCTUnwrap(Attachment(json: ["id": "f2", "name": "a.mov", "mime": "video/quicktime"])).poster)
        XCTAssertFalse(try XCTUnwrap(Attachment(json: ["id": "f2", "name": "a.mov", "mime": "video/quicktime", "poster": "yes"])).poster)

        let lenient = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"f3","name":"b.mov","mime":"video/quicktime","size":5,"poster":"1"}"#.utf8))
        XCTAssertFalse(lenient.poster)
        let flagged = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"f3","name":"b.mov","mime":"video/quicktime","size":5,"poster":true}"#.utf8))
        XCTAssertTrue(flagged.poster)

        let plain = try XCTUnwrap(String(data: JSONEncoder().encode(video(poster: false)), encoding: .utf8))
        XCTAssertFalse(plain.contains("poster"))
        let withPoster = video(poster: true)
        XCTAssertEqual(try JSONDecoder().decode(Attachment.self, from: JSONEncoder().encode(withPoster)), withPoster)
        let photo = Attachment(id: "f4", name: "d.gif", mime: "image/gif", size: 12, width: 3, height: 4)
        XCTAssertEqual(try JSONDecoder().decode(Attachment.self, from: JSONEncoder().encode(photo)), photo)
    }

    func testVideoRatioFallsBackToWidescreenAndDurationToTheTranscript() {
        let bare = video(width: nil, height: nil, duration: nil)
        XCTAssertEqual(bare.videoRatio, 16.0 / 9.0, accuracy: 0.0001)
        XCTAssertNil(bare.videoDuration)
        var spoken = bare
        spoken.transcript = AttachmentTranscript(state: .done, id: "ft1", words: 12, duration: 61)
        XCTAssertEqual(spoken.videoDuration, 61)
        XCTAssertEqual(video(width: 270, height: 480).videoRatio, 0.5625, accuracy: 0.0001)
    }

    func testVideosMayBeTwoGigabytesAndUploadFromDisk() {
        let gigabytes = 2 * 1024 * 1024 * 1024
        XCTAssertEqual(AttachmentLimits.maxVideoBytes, gigabytes)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "video/mp4", name: "clip.mp4"), gigabytes)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "application/octet-stream", name: "a.mkv"), gigabytes)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "audio/mp4", name: "a.mp4"), AttachmentLimits.maxAudioBytes)
        XCTAssertEqual(AttachmentLimits.maxBytes(mime: "application/pdf", name: "a.pdf"), AttachmentLimits.maxFileBytes)
        XCTAssertEqual(AttachmentLimits.tooLargeText(mime: "video/quicktime", name: "IMG.MOV"), "Larger than 2 GB")
        XCTAssertEqual(AttachmentLimits.tooLargeText(mime: "audio/mp4", name: "a.m4a"), "Larger than 500 MB")
        XCTAssertNil(AttachmentLimits.problem(size: gigabytes, mime: "video/mp4", name: "clip.mp4"))
        XCTAssertEqual(AttachmentLimits.problem(size: gigabytes + 1, mime: "video/mp4", name: "clip.mp4"), "Larger than 2 GB")
        XCTAssertEqual(AttachmentLimits.problem(size: 0, mime: "video/mp4", name: "clip.mp4"), "The file is empty")
        XCTAssertNil(AttachmentLimits.problem(size: 600 * 1024 * 1024, mime: "", name: "a.mov"))
        XCTAssertTrue(AttachmentLimits.uploadsFromDisk(mime: "video/mp4", name: "clip.mp4", size: 10))
        XCTAssertTrue(AttachmentLimits.uploadsFromDisk(mime: "", name: "a.webm", size: 10))
        XCTAssertFalse(AttachmentLimits.uploadsFromDisk(mime: "image/png", name: "a.png", size: 10))
    }

    func testPosterEndpoint() {
        let socket = URL(string: "wss://box.tail.ts.net:8443/ws")!
        XCTAssertEqual(FileEndpoint.poster(socket: socket, fileId: "fv1")?.absoluteString, "https://box.tail.ts.net:8443/files/fv1?poster=1")
        XCTAssertEqual(FileEndpoint.poster(socket: URL(string: "ws://127.0.0.1:4831/ws")!, fileId: "a b")?.absoluteString, "http://127.0.0.1:4831/files/a%20b?poster=1")
        XCTAssertNil(FileEndpoint.poster(socket: URL(string: "ftp://x/ws")!, fileId: "fv1"))
    }

    func testSummaryClockAndSpokenText() {
        let clip = video()
        let portrait = video("fv2", "portrait.mov", mime: "video/quicktime", width: 270, height: 480, duration: nil)
        let photo = Attachment(id: "f1", name: "a.png", mime: "image/png", size: 3)
        XCTAssertEqual(AttachmentText.summary([clip]), "Video")
        XCTAssertEqual(AttachmentText.summary([clip, portrait]), "2 videos")
        XCTAssertEqual(AttachmentText.summary([clip, photo]), "clip.mp4 and 1 more")
        XCTAssertEqual(AttachmentText.summary([photo, clip]), "a.png and 1 more")
        XCTAssertEqual(AttachmentText.quote([clip]), "Video")

        XCTAssertEqual(AttachmentText.clock(0), "0:00")
        XCTAssertEqual(AttachmentText.clock(-3), "0:00")
        XCTAssertEqual(AttachmentText.clock(.nan), "0:00")
        XCTAssertEqual(AttachmentText.clock(0.2), "0:01")
        XCTAssertEqual(AttachmentText.clock(4), "0:04")
        XCTAssertEqual(AttachmentText.clock(6.6), "0:07")
        XCTAssertEqual(AttachmentText.clock(59.4), "0:59")
        XCTAssertEqual(AttachmentText.clock(59.6), "1:00")
        XCTAssertEqual(AttachmentText.clock(72), "1:12")
        XCTAssertEqual(AttachmentText.clock(605), "10:05")
        XCTAssertEqual(AttachmentText.clock(3723), "1:02:03")
        XCTAssertEqual(AttachmentText.clock(36000), "10:00:00")
        XCTAssertEqual(AttachmentText.videoClock(clip), "0:04")
        XCTAssertNil(AttachmentText.videoClock(portrait))

        XCTAssertEqual(AttachmentText.spokenVideo(clip), "Video clip.mp4, 0:04")
        XCTAssertEqual(AttachmentText.spokenVideo(portrait), "Video portrait.mov")
        XCTAssertEqual(AttachmentText.spoken(clip), "Video clip.mp4, 0:04")
        let webm = video("fv3", "screen.webm", mime: "video/webm", size: 2048, duration: 72)
        XCTAssertEqual(AttachmentText.spoken(webm), "screen.webm, 1:12, 2 KB")
        let silent = video("fv4", "old.avi", mime: "video/x-msvideo", size: 2048, duration: nil)
        XCTAssertEqual(AttachmentText.spoken(silent), "old.avi, 2 KB")
    }

    func testServerFilesKnowVideos() throws {
        let json = #"{"ok":true,"path":"/home/u/crew-snapshot/clip.mp4","display":"~/crew-snapshot/clip.mp4","name":"clip.mp4","size":79987,"modifiedAt":"2026-12-15T10:00:00.000Z","kind":"video","mime":"video/mp4","raw":"/api/fs/raw?path=%2Fhome%2Fu%2Fcrew-snapshot%2Fclip.mp4"}"#
        guard case .file(let file) = try XCTUnwrap(ServerFileResponse.decode(Data(json.utf8))) else {
            return XCTFail("not a file")
        }
        XCTAssertEqual(file.kind, .video)
        XCTAssertEqual(file.mime, "video/mp4")
        XCTAssertFalse(file.isPDF)
        let future = #"{"ok":true,"path":"/a/b.glb","kind":"model"}"#
        guard case .file(let other) = try XCTUnwrap(ServerFileResponse.decode(Data(future.utf8))) else {
            return XCTFail("not a file")
        }
        XCTAssertEqual(other.kind, .unknown)
    }

    func testSpaceNeededToCopyAndCompress() {
        let megabytes: Int64 = 1024 * 1024
        XCTAssertEqual(VideoShrink.spaceNeeded(bytes: 0), 200 * megabytes)
        XCTAssertEqual(VideoShrink.spaceNeeded(bytes: 100 * 1024 * 1024), 300 * megabytes)
        XCTAssertEqual(VideoShrink.spaceNeeded(bytes: 2 * 1024 * 1024 * 1024), 3 * 1024 * megabytes)
        XCTAssertEqual(VideoShrink.spaceNeeded(bytes: -5), 200 * megabytes)
    }

    func testCompressionPlan() {
        let megabytes = 1024 * 1024
        let small = VideoShrink.plan(name: "IMG_0001.MOV", mime: "video/quicktime", width: 1920, height: 1080, bytes: 150 * megabytes)
        XCTAssertEqual(small, VideoPlan(compress: false, width: 1920, height: 1080, name: "IMG_0001.MOV", mime: "video/quicktime"))
        let portraitHD = VideoShrink.plan(name: "IMG_0002.MOV", mime: "video/quicktime", width: 1080, height: 1920, bytes: 50 * megabytes)
        XCTAssertFalse(portraitHD.compress)

        let fourK = VideoShrink.plan(name: "IMG_0003.MOV", mime: "video/quicktime", width: 3840, height: 2160, bytes: 90 * megabytes)
        XCTAssertEqual(fourK, VideoPlan(compress: true, width: 1920, height: 1080, name: "IMG_0003.mp4", mime: "video/mp4"))
        let portrait4K = VideoShrink.plan(name: "IMG_0004.mov", mime: "video/quicktime", width: 2160, height: 3840, bytes: 90 * megabytes)
        XCTAssertEqual(portrait4K, VideoPlan(compress: true, width: 1080, height: 1920, name: "IMG_0004.mp4", mime: "video/mp4"))
        let square = VideoShrink.plan(name: "sq.mp4", mime: "video/mp4", width: 1440, height: 1440, bytes: 10 * megabytes)
        XCTAssertEqual(square, VideoPlan(compress: true, width: 1080, height: 1080, name: "sq.mp4", mime: "video/mp4"))
        let wide = VideoShrink.plan(name: "pano", mime: "video/quicktime", width: 2560, height: 1080, bytes: 10 * megabytes)
        XCTAssertEqual(wide, VideoPlan(compress: true, width: 1920, height: 810, name: "pano.mp4", mime: "video/mp4"))

        let heavy = VideoShrink.plan(name: "long.mov", mime: "video/quicktime", width: 1280, height: 720, bytes: 200 * megabytes + 1)
        XCTAssertEqual(heavy, VideoPlan(compress: true, width: 1280, height: 720, name: "long.mp4", mime: "video/mp4"))
        XCTAssertFalse(VideoShrink.plan(name: "edge.mov", mime: "video/quicktime", width: 1280, height: 720, bytes: 200 * megabytes).compress)

        let unknownSize = VideoShrink.plan(name: "x.mov", mime: "video/quicktime", width: 0, height: 0, bytes: 300 * megabytes)
        XCTAssertEqual(unknownSize, VideoPlan(compress: true, width: nil, height: nil, name: "x.mp4", mime: "video/mp4"))
        let unknownSmall = VideoShrink.plan(name: "x.mov", mime: "video/quicktime", width: 0, height: 0, bytes: megabytes)
        XCTAssertEqual(unknownSmall, VideoPlan(compress: false, width: nil, height: nil, name: "x.mov", mime: "video/quicktime"))
        XCTAssertEqual(VideoShrink.plan(name: "", mime: "video/quicktime", width: 3840, height: 2160, bytes: 1).name, "video.mp4")

        XCTAssertEqual(VideoShrink.fitted(width: 1921, height: 1081).map { [$0.width, $0.height] }, [1920, 1080])
        XCTAssertEqual(VideoShrink.fitted(width: 640, height: 360).map { [$0.width, $0.height] }, [640, 360])
        XCTAssertNil(VideoShrink.fitted(width: 0, height: 360))
    }

    func testCompressingDraftsCountAsUploading() throws {
        var drafts = AttachmentDrafts()
        let id = try XCTUnwrap(drafts.add(agentId: "rvn", name: "Video 2026-12-15 at 10.00.00.mov", mime: "video/quicktime")).id
        XCTAssertTrue(try XCTUnwrap(drafts.draft(id)).isVideo)
        drafts.setDuration(id, 7.4)
        XCTAssertEqual(drafts.draft(id)?.duration, 7.4)
        drafts.setDuration(id, .infinity)
        XCTAssertNil(drafts.draft(id)?.duration)
        drafts.setDuration(id, 7.4)

        drafts.compressing(id, 0.25)
        XCTAssertEqual(drafts.draft(id)?.state, .compressing)
        XCTAssertEqual(drafts.draft(id)?.progress, 0.25)
        XCTAssertEqual(drafts.readiness(for: "rvn"), .uploading)
        drafts.compressing(id, 7)
        XCTAssertEqual(drafts.draft(id)?.progress, 1)
        drafts.progress(id, 0.5)
        XCTAssertEqual(drafts.draft(id)?.progress, 1)

        XCTAssertTrue(drafts.prepared(id, name: "Video 2026-12-15 at 10.00.00.mp4", mime: "video/mp4", size: 1000))
        XCTAssertEqual(drafts.draft(id)?.state, .uploading)
        XCTAssertEqual(drafts.draft(id)?.progress, 0)
        XCTAssertEqual(drafts.draft(id)?.duration, 7.4)
        drafts.compressing(id, 0.5)
        XCTAssertEqual(drafts.draft(id)?.state, .uploading)
        XCTAssertEqual(drafts.draft(id)?.progress, 0)

        let big = try XCTUnwrap(drafts.add(agentId: "rvn", name: "huge.mov", mime: "video/quicktime")).id
        XCTAssertFalse(drafts.prepared(big, name: "huge.mov", mime: "video/quicktime", size: AttachmentLimits.maxVideoBytes + 1))
        XCTAssertEqual(drafts.draft(big)?.error, "Larger than 2 GB")
    }

    func testAllBytesSentIsProcessingUntilTheServerAnswers() throws {
        var drafts = AttachmentDrafts()
        let id = try XCTUnwrap(drafts.add(agentId: "rvn", name: "clip.mp4", mime: "video/mp4")).id
        XCTAssertFalse(try XCTUnwrap(drafts.draft(id)).isProcessing)
        XCTAssertTrue(drafts.prepared(id, name: "clip.mp4", mime: "video/mp4", size: 79987))
        drafts.progress(id, 0.6)
        XCTAssertFalse(try XCTUnwrap(drafts.draft(id)).isProcessing)
        drafts.progress(id, 1)
        XCTAssertTrue(try XCTUnwrap(drafts.draft(id)).isProcessing)
        XCTAssertEqual(drafts.readiness(for: "rvn"), .uploading)
        drafts.uploaded(id, file: video(poster: false))
        XCTAssertFalse(try XCTUnwrap(drafts.draft(id)).isProcessing)
        XCTAssertGreaterThanOrEqual(URLSessionFileUploader.requestTimeout, 180)
        XCTAssertGreaterThanOrEqual(URLSessionFileUploader.resourceTimeout, 3600)
    }

    func tempFile(_ bytes: Data, ext: String = "mp4") throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("crewkit-video-\(UUID().uuidString).\(ext)")
        try bytes.write(to: url)
        return url
    }

    @MainActor
    func testRemovingADraftCancelsItsPreparation() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "ws://127.0.0.1:4810/ws") })
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG.MOV", mime: "video/quicktime"))
        let work = Task<Void, Never> {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 10_000_000)
            }
        }
        uploads.preparing(id, task: work)
        uploads.compressing(id, progress: 0.4)
        XCTAssertEqual(uploads.list(for: "rvn").first?.state, .compressing)
        XCTAssertTrue(uploads.isActive(id))
        uploads.remove(id)
        XCTAssertFalse(uploads.isActive(id))
        XCTAssertTrue(work.isCancelled)

        let late = Task<Void, Never> {}
        uploads.preparing(id, task: late)
        XCTAssertTrue(late.isCancelled)
        XCTAssertEqual(fake.count, 0)
    }

    @MainActor
    func testPreparedVideoUploadsFromDiskWithoutCancellingItsPreparation() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "ws://127.0.0.1:4810/ws") })
        let bytes = Data(repeating: 3, count: 2048)
        let path = try tempFile(bytes)
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG.MOV", mime: "video/quicktime"))
        let work = Task<Void, Never> {}
        uploads.preparing(id, task: work)
        uploads.setPreview(id, Data([0xFF, 0xD8]))
        uploads.setDuration(id, 4)
        uploads.prepared(id, file: path, name: "IMG.mp4", mime: "video/mp4")
        XCTAssertFalse(work.isCancelled)
        let draft = try XCTUnwrap(uploads.list(for: "rvn").first)
        XCTAssertEqual(draft.state, .uploading)
        XCTAssertEqual(draft.name, "IMG.mp4")
        XCTAssertEqual(draft.duration, 4)
        XCTAssertEqual(draft.preview, Data([0xFF, 0xD8]))
        let started = await eventually { fake.count == 1 }
        XCTAssertTrue(started)
        XCTAssertEqual(fake.call(0).data, bytes)
        XCTAssertEqual(fake.call(0).mime, "video/mp4")
        XCTAssertEqual(fake.call(0).url.absoluteString, "http://127.0.0.1:4810/api/files?agent=rvn&name=IMG.mp4")
        let file = Attachment(id: "fv9", name: "IMG.mp4", mime: "video/mp4", size: 2048, width: 1920, height: 1080, duration: 4, poster: true)
        fake.succeed(0, file)
        let ready = await eventually { @MainActor in uploads.readiness(for: "rvn") == .ready([file]) }
        XCTAssertTrue(ready)
        XCTAssertFalse(FileManager.default.fileExists(atPath: path.path))
    }

    @MainActor
    func testFailedCompressionKeepsTheFileAndRetryPreparesAgain() async throws {
        let fake = FakeUploader()
        let uploads = AttachmentUploads(uploader: fake, socketURL: { URL(string: "ws://127.0.0.1:4810/ws") })
        let path = try tempFile(Data(repeating: 5, count: 4096), ext: "mov")
        let id = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG.MOV", mime: "video/quicktime"))
        uploads.compressing(id, progress: 0.3)
        var runs = 0
        uploads.prepareFailed(id, error: "Couldn’t compress the video", keeping: path) {
            runs += 1
            return Task<Void, Never> {}
        }
        var draft = try XCTUnwrap(uploads.list(for: "rvn").first)
        XCTAssertEqual(draft.state, .failed)
        XCTAssertEqual(draft.error, "Couldn’t compress the video")
        XCTAssertEqual(uploads.readiness(for: "rvn"), .failed)
        XCTAssertTrue(FileManager.default.fileExists(atPath: path.path))

        uploads.retry(id)
        XCTAssertEqual(runs, 1)
        draft = try XCTUnwrap(uploads.list(for: "rvn").first)
        XCTAssertEqual(draft.state, .preparing)
        XCTAssertNil(draft.error)
        XCTAssertTrue(FileManager.default.fileExists(atPath: path.path))
        uploads.retry(id)
        XCTAssertEqual(runs, 1)

        uploads.prepareFailed(id, error: "Couldn’t compress the video", keeping: path) {
            runs += 1
            return Task<Void, Never> {}
        }
        uploads.remove(id)
        XCTAssertFalse(FileManager.default.fileExists(atPath: path.path))
        XCTAssertEqual(runs, 1)
        XCTAssertEqual(fake.count, 0)

        let kept = try tempFile(Data([1]), ext: "mov")
        let failed = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG.MOV", mime: "video/quicktime"))
        uploads.prepareFailed(failed, error: "Couldn’t compress the video", keeping: kept) {
            runs += 1
            return Task<Void, Never> {}
        }
        let busy = try XCTUnwrap(uploads.begin(agentId: "rvn", name: "IMG2.MOV", mime: "video/quicktime"))
        let work = Task<Void, Never> {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 10_000_000)
            }
        }
        uploads.preparing(busy, task: work)
        uploads.removeAll()
        XCTAssertTrue(work.isCancelled)
        XCTAssertFalse(FileManager.default.fileExists(atPath: kept.path))
        uploads.retry(failed)
        XCTAssertEqual(runs, 1)
        XCTAssertEqual(uploads.readiness(for: "rvn"), .empty)

        let gone = try tempFile(Data([1]), ext: "mov")
        uploads.prepareFailed("missing", error: "Couldn’t compress the video", keeping: gone) {
            Task<Void, Never> {}
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: gone.path))
    }

    func testUploadAnswerWithAVideoAndTheTooLargeRefusal() {
        let body = Data(#"{"ok":true,"file":{"id":"fv1","name":"clip.mp4","mime":"video/mp4","size":79987,"width":480,"height":270,"duration":4,"poster":true}}"#.utf8)
        XCTAssertEqual(try UploadResponse.parse(status: 200, body: body).get(), video(poster: true))
        let refused = Data(#"{"ok":false,"error":"The video is larger than 2 GB."}"#.utf8)
        guard case .failure(let failure) = UploadResponse.parse(status: 413, body: refused) else {
            return XCTFail("a 413 must fail")
        }
        XCTAssertEqual(failure.message, "The video is larger than 2 GB.")
    }
}
