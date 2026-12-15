import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct AttachmentTranscript: Codable, Hashable, Sendable {
    public enum State: String, Codable, Hashable, Sendable {
        case pending
        case done
        case failed
        case skipped
    }

    public var state: State
    public var id: String?
    public var words: Int?
    public var language: String?
    public var speakers: Int?
    public var duration: Double?
    public var error: String?

    public init(state: State, id: String? = nil, words: Int? = nil, language: String? = nil, speakers: Int? = nil, duration: Double? = nil, error: String? = nil) {
        self.state = state
        self.id = id
        self.words = words
        self.language = language
        self.speakers = speakers
        self.duration = duration
        self.error = error
    }

    public init?(json: JSONValue?) {
        guard let json, let raw = json["state"]?.stringValue, let state = State(rawValue: raw) else { return nil }
        self.state = state
        id = AttachmentTranscript.text(json["id"]?.stringValue)
        words = json["words"]?.intValue.flatMap { $0 >= 0 ? $0 : nil }
        language = AttachmentTranscript.text(json["language"]?.stringValue)
        speakers = json["speakers"]?.intValue.flatMap { $0 > 0 ? $0 : nil }
        duration = Attachment.seconds(json["duration"]?.doubleValue)
        error = AttachmentTranscript.text(json["error"]?.stringValue)
    }

    enum CodingKeys: String, CodingKey {
        case state, id, words, language, speakers, duration, error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let raw = c.lenient(String.self, .state), let state = State(rawValue: raw) else {
            throw DecodingError.dataCorruptedError(forKey: .state, in: c, debugDescription: "Unknown transcript state")
        }
        self.state = state
        id = AttachmentTranscript.text(c.lenient(String.self, .id))
        words = c.lenient(Int.self, .words).flatMap { $0 >= 0 ? $0 : nil }
        language = AttachmentTranscript.text(c.lenient(String.self, .language))
        speakers = c.lenient(Int.self, .speakers).flatMap { $0 > 0 ? $0 : nil }
        duration = Attachment.seconds(c.lenient(Double.self, .duration))
        error = AttachmentTranscript.text(c.lenient(String.self, .error))
    }

    public var fileId: String? {
        state == .done ? id : nil
    }

    static func text(_ value: String?) -> String? {
        guard let value else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

public struct Attachment: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var mime: String
    public var size: Int
    public var width: Int?
    public var height: Int?
    public var duration: Double?
    public var transcript: AttachmentTranscript?
    public var poster: Bool

    public init(id: String, name: String, mime: String, size: Int, width: Int? = nil, height: Int? = nil, duration: Double? = nil, transcript: AttachmentTranscript? = nil, poster: Bool = false) {
        self.id = id
        self.name = name
        self.mime = mime
        self.size = size
        self.width = width
        self.height = height
        self.duration = duration
        self.transcript = transcript
        self.poster = poster
    }

    public init?(json: JSONValue?) {
        guard let json, let id = json["id"]?.stringValue, let name = json["name"]?.stringValue, let mime = json["mime"]?.stringValue else { return nil }
        self.id = id
        self.name = name
        self.mime = mime
        self.size = json["size"]?.intValue ?? 0
        self.width = json["width"]?.intValue.flatMap { $0 > 0 ? $0 : nil }
        self.height = json["height"]?.intValue.flatMap { $0 > 0 ? $0 : nil }
        self.duration = Attachment.seconds(json["duration"]?.doubleValue)
        self.transcript = AttachmentTranscript(json: json["transcript"])
        self.poster = json["poster"]?.boolValue == true
    }

    enum CodingKeys: String, CodingKey {
        case id, name, mime, size, width, height, duration, transcript, poster
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        mime = try c.decode(String.self, forKey: .mime)
        size = c.lenient(Int.self, .size) ?? 0
        width = c.lenient(Int.self, .width).flatMap { $0 > 0 ? $0 : nil }
        height = c.lenient(Int.self, .height).flatMap { $0 > 0 ? $0 : nil }
        duration = Attachment.seconds(c.lenient(Double.self, .duration))
        transcript = c.lenient(AttachmentTranscript.self, .transcript)
        poster = c.lenient(Bool.self, .poster) ?? false
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encode(mime, forKey: .mime)
        try c.encode(size, forKey: .size)
        try c.encodeIfPresent(width, forKey: .width)
        try c.encodeIfPresent(height, forKey: .height)
        try c.encodeIfPresent(duration, forKey: .duration)
        try c.encodeIfPresent(transcript, forKey: .transcript)
        if poster {
            try c.encode(true, forKey: .poster)
        }
    }

    public var isImage: Bool {
        AttachmentLimits.inlineImageTypes.contains(mime.lowercased())
    }

    public var isInlineImage: Bool {
        isImage && (width ?? 0) > 0 && (height ?? 0) > 0
    }

    public var isAudio: Bool {
        AudioFiles.isAudio(mime: mime, name: name)
    }

    public var audioDuration: Double? {
        duration ?? transcript?.duration
    }

    public var isVideo: Bool {
        VideoFiles.isVideo(mime: mime, name: name)
    }

    public var isPlayableVideo: Bool {
        VideoFiles.isPlayable(mime: mime, name: name)
    }

    public var videoDuration: Double? {
        duration ?? transcript?.duration
    }

    public var videoRatio: Double {
        aspectRatio ?? 16.0 / 9.0
    }

    public var aspectRatio: Double? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return Double(width) / Double(height)
    }

    static func seconds(_ value: Double?) -> Double? {
        guard let value, value.isFinite, value > 0 else { return nil }
        return value
    }
}

public enum AudioFiles {
    public static let extensions: Set<String> = ["m4a", "mp3", "wav", "aac", "caf", "ogg", "oga", "opus", "flac", "amr", "aif", "aiff", "weba"]

    static let types: [String: String] = [
        "m4a": "audio/mp4",
        "mp3": "audio/mpeg",
        "wav": "audio/wav",
        "aac": "audio/aac",
        "caf": "audio/x-caf",
        "ogg": "audio/ogg",
        "oga": "audio/ogg",
        "opus": "audio/opus",
        "flac": "audio/flac",
        "amr": "audio/amr",
        "aif": "audio/aiff",
        "aiff": "audio/aiff",
        "weba": "audio/webm",
    ]

    public static func fileExtension(_ name: String) -> String {
        guard let dot = name.lastIndex(of: "."), dot > name.startIndex else { return "" }
        return String(name[name.index(after: dot)...]).lowercased()
    }

    public static func isAudio(mime: String, name: String) -> Bool {
        if mime.lowercased().hasPrefix("audio/") { return true }
        return extensions.contains(fileExtension(name))
    }

    public static func mime(forName name: String) -> String? {
        types[fileExtension(name)]
    }
}

public enum AttachmentLimits {
    public static let maxPerMessage: Int = 10
    public static let maxFileBytes: Int = 25 * 1024 * 1024
    public static let maxAudioBytes: Int = 500 * 1024 * 1024
    public static let maxVideoBytes: Int = 2 * 1024 * 1024 * 1024
    public static let imageMaxSide: Int = 2000
    public static let imageSoftMaxBytes: Int = 3_670_016
    public static let agentImageMaxBytes: Int = 3_932_160
    public static let inlineImageTypes: Set<String> = ["image/png", "image/jpeg", "image/gif", "image/webp"]

    public static func maxBytes(mime: String, name: String) -> Int {
        if AudioFiles.isAudio(mime: mime, name: name) { return maxAudioBytes }
        if VideoFiles.isVideo(mime: mime, name: name) { return maxVideoBytes }
        return maxFileBytes
    }

    public static func tooLargeText(mime: String, name: String) -> String {
        if AudioFiles.isAudio(mime: mime, name: name) { return "Larger than 500 MB" }
        if VideoFiles.isVideo(mime: mime, name: name) { return "Larger than 2 GB" }
        return "Larger than 25 MB"
    }

    public static func problem(size: Int, mime: String, name: String) -> String? {
        if size <= 0 { return "The file is empty" }
        if size > maxBytes(mime: mime, name: name) { return tooLargeText(mime: mime, name: name) }
        return nil
    }

    public static func uploadsFromDisk(mime: String, name: String, size: Int) -> Bool {
        AudioFiles.isAudio(mime: mime, name: name) || VideoFiles.isVideo(mime: mime, name: name) || size > maxFileBytes
    }
}

public enum AttachmentText {
    public static func size(_ bytes: Int) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return "\(Int((Double(bytes) / 1024).rounded())) KB" }
        let megabytes = Double(bytes) / (1024 * 1024)
        if bytes < 10 * 1024 * 1024 {
            let tenths = Int((megabytes * 10).rounded())
            return "\(tenths / 10).\(tenths % 10) MB"
        }
        return "\(Int(megabytes.rounded())) MB"
    }

    public static func summary(_ list: [Attachment]) -> String {
        guard let first = list.first else { return "" }
        if list.allSatisfy(\.isImage) { return list.count == 1 ? "Image" : "\(list.count) images" }
        if list.allSatisfy(\.isVideo) { return list.count == 1 ? "Video" : "\(list.count) videos" }
        return list.count == 1 ? first.name : "\(first.name) and \(list.count - 1) more"
    }

    public static func quote(_ list: [Attachment]) -> String {
        summary(list)
    }

    public static func duration(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds > 0 else { return "" }
        let bounded = min(seconds, 1_000_000_000)
        let whole = max(1, Int(bounded.rounded()))
        if whole < 60 { return "\(whole) s" }
        let minutes = max(1, Int((bounded / 60).rounded()))
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        let rest = minutes % 60
        return rest == 0 ? "\(hours) h" : "\(hours) h \(rest) min"
    }

    public static func clock(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds > 0 else { return "0:00" }
        let total = max(1, Int(min(seconds, 1_000_000_000).rounded()))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let rest = total % 60
        let two = rest < 10 ? "0\(rest)" : "\(rest)"
        if hours > 0 {
            let mm = minutes < 10 ? "0\(minutes)" : "\(minutes)"
            return "\(hours):\(mm):\(two)"
        }
        return "\(minutes):\(two)"
    }

    public static func videoClock(_ file: Attachment) -> String? {
        file.videoDuration.map { clock($0) }
    }

    public static func count(_ value: Int) -> String {
        let digits: [Character] = Array(String(value.magnitude))
        var out = ""
        for (index, digit) in digits.enumerated() {
            if index > 0 && (digits.count - index) % 3 == 0 {
                out.append(",")
            }
            out.append(digit)
        }
        return value < 0 ? "-" + out : out
    }

    public static func audioDetail(_ file: Attachment) -> String {
        let bytes = size(file.size)
        guard let seconds = file.audioDuration else { return bytes }
        return "\(duration(seconds)) · \(bytes)"
    }

    public static func words(_ value: Int) -> String {
        value == 1 ? "1 word" : "\(count(value)) words"
    }

    public static func transcript(_ transcript: AttachmentTranscript) -> String {
        switch transcript.state {
        case .pending: return "Transcribing…"
        case .done: return "Transcript"
        case .failed: return "Transcript failed"
        case .skipped: return "Not transcribed"
        }
    }

    public static func transcriptDetail(_ transcript: AttachmentTranscript) -> String? {
        switch transcript.state {
        case .done: return transcript.words.map { words($0) }
        case .skipped, .failed: return transcript.error
        case .pending: return nil
        }
    }

    public static func transcriptName(for recording: String) -> String {
        let base: String
        if let dot = recording.lastIndex(of: "."), dot > recording.startIndex {
            base = String(recording[..<dot])
        } else {
            base = recording
        }
        return (base.isEmpty ? "recording" : base) + ".transcript.md"
    }

    public static func spokenVideo(_ file: Attachment) -> String {
        guard let clock = videoClock(file) else { return "Video \(file.name)" }
        return "Video \(file.name), \(clock)"
    }

    public static func spoken(_ file: Attachment) -> String {
        if file.isPlayableVideo { return spokenVideo(file) }
        guard file.isAudio else {
            guard file.isVideo, let clock = videoClock(file) else { return "\(file.name), \(size(file.size))" }
            return "\(file.name), \(clock), \(size(file.size))"
        }
        var parts: [String] = [file.name, audioDetail(file)]
        if let state = file.transcript {
            parts.append(transcript(state))
            if let detail = transcriptDetail(state) {
                parts.append(detail)
            }
        }
        return parts.joined(separator: ", ")
    }
}

extension Message {
    public var attachments: [Attachment] {
        guard kind == .text, let list = body["attachments"]?.arrayValue else { return [] }
        return list.compactMap { Attachment(json: $0) }
    }
}

public enum FileEndpoint {
    public static func httpBase(socket: URL) -> URL? {
        guard var parts = URLComponents(url: socket, resolvingAgainstBaseURL: false), let scheme = parts.scheme?.lowercased() else { return nil }
        switch scheme {
        case "wss", "https": parts.scheme = "https"
        case "ws", "http": parts.scheme = "http"
        default: return nil
        }
        guard let host = parts.host, !host.isEmpty else { return nil }
        parts.user = nil
        parts.password = nil
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }

    public static func upload(socket: URL, agentId: String, name: String) -> URL? {
        guard let base = httpBase(socket: socket) else { return nil }
        return URL(string: "\(base.absoluteString)/api/files?agent=\(encodeComponent(agentId))&name=\(encodeComponent(name))")
    }

    public static func download(socket: URL, fileId: String) -> URL? {
        guard let base = httpBase(socket: socket) else { return nil }
        return URL(string: "\(base.absoluteString)/files/\(encodeComponent(fileId))")
    }

    public static func poster(socket: URL, fileId: String) -> URL? {
        guard let base = httpBase(socket: socket) else { return nil }
        return URL(string: "\(base.absoluteString)/files/\(encodeComponent(fileId))?poster=1")
    }

    private static let kept: Set<UInt8> = Set(Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()".utf8))
    private static let hex: [Character] = Array("0123456789ABCDEF")

    public static func encodeComponent(_ text: String) -> String {
        var out = ""
        out.reserveCapacity(text.utf8.count)
        for byte in text.utf8 {
            if kept.contains(byte) {
                out.append(Character(Unicode.Scalar(byte)))
            } else {
                out.append("%")
                out.append(hex[Int(byte >> 4)])
                out.append(hex[Int(byte & 0x0F)])
            }
        }
        return out
    }
}

public struct ImagePlan: Hashable, Sendable {
    public enum Format: String, Hashable, Sendable {
        case original
        case png
        case jpeg
    }

    public var format: Format
    public var width: Int
    public var height: Int
    public var quality: Double
    public var name: String
    public var mime: String

    public init(format: Format, width: Int, height: Int, quality: Double, name: String, mime: String) {
        self.format = format
        self.width = width
        self.height = height
        self.quality = quality
        self.name = name
        self.mime = mime
    }
}

public enum ImageShrink {
    public static let resizable: Set<String> = ["image/png", "image/jpeg", "image/webp"]

    static let jpegQuality = 0.9
    static let pngFallbackQuality = 0.88
    static let qualityStep = 0.15
    static let minQuality = 0.45

    public static func isHEIC(_ mime: String) -> Bool {
        let type = mime.lowercased()
        return type == "image/heic" || type == "image/heif"
    }

    public static func plan(mime: String, name: String, width: Int, height: Int, bytes: Int) -> ImagePlan {
        let type = mime.lowercased()
        let heic = isHEIC(type)
        let original = ImagePlan(format: .original, width: width, height: height, quality: 1, name: name, mime: mime)
        guard resizable.contains(type) || heic, width > 0, height > 0 else { return original }
        let side = max(width, height)
        if !heic && side <= AttachmentLimits.imageMaxSide && bytes <= AttachmentLimits.imageSoftMaxBytes { return original }
        let scale = min(1, Double(AttachmentLimits.imageMaxSide) / Double(side))
        let newWidth = max(1, Int((Double(width) * scale).rounded()))
        let newHeight = max(1, Int((Double(height) * scale).rounded()))
        if heic || type == "image/webp" {
            return ImagePlan(format: .jpeg, width: newWidth, height: newHeight, quality: jpegQuality, name: renamed(name, ext: ".jpg"), mime: "image/jpeg")
        }
        if type == "image/png" {
            return ImagePlan(format: .png, width: newWidth, height: newHeight, quality: 1, name: name, mime: mime)
        }
        return ImagePlan(format: .jpeg, width: newWidth, height: newHeight, quality: jpegQuality, name: name, mime: "image/jpeg")
    }

    public static func next(after plan: ImagePlan, encodedBytes: Int) -> ImagePlan? {
        switch plan.format {
        case .png:
            guard encodedBytes > AttachmentLimits.imageSoftMaxBytes else { return nil }
            return ImagePlan(format: .jpeg, width: plan.width, height: plan.height, quality: pngFallbackQuality, name: renamed(plan.name, ext: ".jpg"), mime: "image/jpeg")
        case .jpeg:
            guard encodedBytes > AttachmentLimits.agentImageMaxBytes else { return nil }
            let quality = ((plan.quality - qualityStep) * 100).rounded() / 100
            guard quality >= minQuality else { return nil }
            var lower = plan
            lower.quality = quality
            return lower
        case .original:
            return nil
        }
    }

    public static func renamed(_ name: String, ext: String) -> String {
        if let dot = name.lastIndex(of: "."), dot > name.startIndex {
            return String(name[..<dot]) + ext
        }
        return (name.isEmpty ? "image" : name) + ext
    }
}

public enum UploadFailure: Error, Hashable, Sendable {
    case server(String)
    case status(Int)
    case noConnection
    case cancelled
    case unreadable

    public var message: String {
        switch self {
        case .server(let text): return text
        case .status(let code): return "Upload failed (\(code))"
        case .noConnection: return "No connection"
        case .cancelled: return "Cancelled"
        case .unreadable: return "Couldn’t read the file"
        }
    }
}

public enum UploadResponse {
    public static func parse(status: Int, body: Data) -> Result<Attachment, UploadFailure> {
        let json = try? JSONDecoder().decode(JSONValue.self, from: body)
        if status == 200, json?["ok"]?.boolValue == true, let file = Attachment(json: json?["file"]) {
            return .success(file)
        }
        if let error = json?["error"]?.stringValue, !error.isEmpty {
            return .failure(.server(error))
        }
        return .failure(.status(status))
    }
}

public protocol FileUploading: Sendable {
    func upload(_ data: Data, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment
    func upload(file: URL, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment
}

extension FileUploading {
    public func upload(file: URL, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        guard let data = try? Data(contentsOf: file) else { throw UploadFailure.unreadable }
        return try await upload(data, to: url, mime: mime, progress: progress)
    }
}

public final class URLSessionFileUploader: FileUploading, @unchecked Sendable {
    public static let requestTimeout: TimeInterval = 240
    public static let resourceTimeout: TimeInterval = 12 * 3600

    private let timeout: TimeInterval

    public init(timeout: TimeInterval = URLSessionFileUploader.requestTimeout) {
        self.timeout = timeout
    }

    public func upload(_ data: Data, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        try await perform(url: url, mime: mime, progress: progress) { (session: URLSession, request: URLRequest, call: UploadCall) -> URLSessionUploadTask in
            session.uploadTask(with: request, from: data) { body, response, error in
                call.complete(body: body, response: response, error: error)
            }
        }
    }

    public func upload(file: URL, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        guard FileManager.default.isReadableFile(atPath: file.path) else { throw UploadFailure.unreadable }
        return try await perform(url: url, mime: mime, progress: progress) { (session: URLSession, request: URLRequest, call: UploadCall) -> URLSessionUploadTask in
            session.uploadTask(with: request, fromFile: file) { body, response, error in
                call.complete(body: body, response: response, error: error)
            }
        }
    }

    private func perform(url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void, make: (URLSession, URLRequest, UploadCall) -> URLSessionUploadTask) async throws -> Attachment {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue(mime.isEmpty ? "application/octet-stream" : mime, forHTTPHeaderField: "Content-Type")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = max(timeout, URLSessionFileUploader.resourceTimeout)
        let delegate = UploadProgressDelegate(progress: progress)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let call = UploadCall()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Attachment, Error>) in
                let task = make(session, request, call)
                call.begin(continuation, task: task)
            }
        } onCancel: {
            call.cancel()
        }
    }
}

private final class UploadCall: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Attachment, Error>?
    private var task: URLSessionTask?
    private var cancelled = false

    var isCancelled: Bool { lock.withLock { cancelled } }

    func complete(body: Data?, response: URLResponse?, error: Error?) {
        if error != nil {
            finish(.failure(isCancelled ? UploadFailure.cancelled : UploadFailure.noConnection))
            return
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        switch UploadResponse.parse(status: status, body: body ?? Data()) {
        case .success(let file): finish(.success(file))
        case .failure(let failure): finish(.failure(failure))
        }
    }

    func begin(_ continuation: CheckedContinuation<Attachment, Error>, task: URLSessionTask) {
        let go: Bool = lock.withLock {
            if cancelled { return false }
            self.continuation = continuation
            self.task = task
            return true
        }
        if go {
            task.resume()
        } else {
            task.cancel()
            continuation.resume(throwing: UploadFailure.cancelled)
        }
    }

    func finish(_ result: Result<Attachment, Error>) {
        let pending: CheckedContinuation<Attachment, Error>? = lock.withLock {
            let pending = continuation
            continuation = nil
            return pending
        }
        pending?.resume(with: result)
    }

    func cancel() {
        let parts: (URLSessionTask?, CheckedContinuation<Attachment, Error>?) = lock.withLock {
            cancelled = true
            let parts = (task, continuation)
            continuation = nil
            return parts
        }
        parts.0?.cancel()
        parts.1?.resume(throwing: UploadFailure.cancelled)
    }
}

private final class UploadProgressDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let progress: @Sendable (Double) -> Void
    private let lock = NSLock()
    private var reported: Double = -1

    init(progress: @escaping @Sendable (Double) -> Void) {
        self.progress = progress
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        let value = min(1, max(0, Double(totalBytesSent) / Double(totalBytesExpectedToSend)))
        let due: Bool = lock.withLock {
            guard value >= 1 || value - reported >= 0.005 else { return false }
            reported = value
            return true
        }
        if due {
            progress(value)
        }
    }
}
