import Foundation

public enum VideoFiles {
    public static let extensions: Set<String> = ["mp4", "mov", "m4v", "webm", "mkv", "avi", "3gp"]
    public static let playableExtensions: Set<String> = ["mp4", "mov", "m4v", "3gp"]
    public static let playableTypes: Set<String> = ["video/mp4", "video/quicktime", "video/x-m4v", "video/3gpp"]

    static let types: [String: String] = [
        "mp4": "video/mp4",
        "mov": "video/quicktime",
        "m4v": "video/x-m4v",
        "webm": "video/webm",
        "mkv": "video/x-matroska",
        "avi": "video/x-msvideo",
        "3gp": "video/3gpp",
    ]

    public static func isVideo(mime: String, name: String) -> Bool {
        if AudioFiles.isAudio(mime: mime, name: name) { return false }
        if mime.lowercased().hasPrefix("video/") { return true }
        return extensions.contains(AudioFiles.fileExtension(name))
    }

    public static func isPlayable(mime: String, name: String) -> Bool {
        guard isVideo(mime: mime, name: name) else { return false }
        let ext = AudioFiles.fileExtension(name)
        if playableExtensions.contains(ext) { return true }
        if extensions.contains(ext) { return false }
        return playableTypes.contains(mime.lowercased())
    }

    public static func mime(forName name: String) -> String? {
        types[AudioFiles.fileExtension(name)]
    }
}

public struct VideoPlan: Hashable, Sendable {
    public var compress: Bool
    public var width: Int?
    public var height: Int?
    public var name: String
    public var mime: String

    public init(compress: Bool, width: Int?, height: Int?, name: String, mime: String) {
        self.compress = compress
        self.width = width
        self.height = height
        self.name = name
        self.mime = mime
    }
}

public enum VideoShrink {
    public static let maxLongSide: Int = 1920
    public static let maxShortSide: Int = 1080
    public static let maxBytes: Int = 200 * 1024 * 1024
    public static let outputMime: String = "video/mp4"
    public static let spareBytes: Int64 = 200 * 1024 * 1024

    public static func spaceNeeded(bytes: Int) -> Int64 {
        let size: Int64 = Int64(max(0, bytes))
        return size + max(size / 2, spareBytes)
    }

    public static func needsCompression(width: Int, height: Int, bytes: Int) -> Bool {
        if bytes > maxBytes { return true }
        guard width > 0, height > 0 else { return false }
        return max(width, height) > maxLongSide || min(width, height) > maxShortSide
    }

    public static func fitted(width: Int, height: Int) -> (width: Int, height: Int)? {
        guard width > 0, height > 0 else { return nil }
        let long = Double(max(width, height))
        let short = Double(min(width, height))
        let scale = min(1, Double(maxLongSide) / long, Double(maxShortSide) / short)
        let newWidth = even(Double(width) * scale)
        let newHeight = even(Double(height) * scale)
        return (newWidth, newHeight)
    }

    public static func plan(name: String, mime: String, width: Int, height: Int, bytes: Int) -> VideoPlan {
        guard needsCompression(width: width, height: height, bytes: bytes) else {
            return VideoPlan(compress: false, width: width > 0 ? width : nil, height: height > 0 ? height : nil, name: name, mime: mime)
        }
        let size = fitted(width: width, height: height)
        return VideoPlan(compress: true, width: size?.width, height: size?.height, name: ImageShrink.renamed(name.isEmpty ? "video" : name, ext: ".mp4"), mime: outputMime)
    }

    static func even(_ value: Double) -> Int {
        max(2, Int((value / 2).rounded()) * 2)
    }
}
