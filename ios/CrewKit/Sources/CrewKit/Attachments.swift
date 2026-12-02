import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct Attachment: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var mime: String
    public var size: Int
    public var width: Int?
    public var height: Int?

    public init(id: String, name: String, mime: String, size: Int, width: Int? = nil, height: Int? = nil) {
        self.id = id
        self.name = name
        self.mime = mime
        self.size = size
        self.width = width
        self.height = height
    }

    public init?(json: JSONValue?) {
        guard let json, let id = json["id"]?.stringValue, let name = json["name"]?.stringValue, let mime = json["mime"]?.stringValue else { return nil }
        self.id = id
        self.name = name
        self.mime = mime
        self.size = json["size"]?.intValue ?? 0
        self.width = json["width"]?.intValue.flatMap { $0 > 0 ? $0 : nil }
        self.height = json["height"]?.intValue.flatMap { $0 > 0 ? $0 : nil }
    }

    enum CodingKeys: String, CodingKey {
        case id, name, mime, size, width, height
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        mime = try c.decode(String.self, forKey: .mime)
        size = c.lenient(Int.self, .size) ?? 0
        width = c.lenient(Int.self, .width).flatMap { $0 > 0 ? $0 : nil }
        height = c.lenient(Int.self, .height).flatMap { $0 > 0 ? $0 : nil }
    }

    public var isImage: Bool {
        AttachmentLimits.inlineImageTypes.contains(mime.lowercased())
    }

    public var isInlineImage: Bool {
        isImage && (width ?? 0) > 0 && (height ?? 0) > 0
    }

    public var aspectRatio: Double? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return Double(width) / Double(height)
    }
}

public enum AttachmentLimits {
    public static let maxPerMessage: Int = 10
    public static let maxFileBytes: Int = 25 * 1024 * 1024
    public static let imageMaxSide: Int = 2000
    public static let imageSoftMaxBytes: Int = 3_670_016
    public static let agentImageMaxBytes: Int = 3_932_160
    public static let inlineImageTypes: Set<String> = ["image/png", "image/jpeg", "image/gif", "image/webp"]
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
        return list.count == 1 ? first.name : "\(first.name) and \(list.count - 1) more"
    }

    public static func quote(_ list: [Attachment]) -> String {
        summary(list)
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

    public var message: String {
        switch self {
        case .server(let text): return text
        case .status(let code): return "Upload failed (\(code))"
        case .noConnection: return "No connection"
        case .cancelled: return "Cancelled"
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
}

public final class URLSessionFileUploader: FileUploading, @unchecked Sendable {
    private let timeout: TimeInterval

    public init(timeout: TimeInterval = 120) {
        self.timeout = timeout
    }

    public func upload(_ data: Data, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue(mime.isEmpty ? "application/octet-stream" : mime, forHTTPHeaderField: "Content-Type")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        let delegate = UploadProgressDelegate(progress: progress)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let call = UploadCall()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Attachment, Error>) in
                let task = session.uploadTask(with: request, from: data) { body, response, error in
                    if error != nil {
                        call.finish(.failure(call.isCancelled ? UploadFailure.cancelled : UploadFailure.noConnection))
                        return
                    }
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    switch UploadResponse.parse(status: status, body: body ?? Data()) {
                    case .success(let file): call.finish(.success(file))
                    case .failure(let failure): call.finish(.failure(failure))
                    }
                }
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

    init(progress: @escaping @Sendable (Double) -> Void) {
        self.progress = progress
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        progress(min(1, max(0, Double(totalBytesSent) / Double(totalBytesExpectedToSend))))
    }
}
