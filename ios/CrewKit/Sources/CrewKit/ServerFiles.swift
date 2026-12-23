import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct ServerFileTarget: Hashable, Sendable {
    public var path: String
    public var line: Int?

    public init(path: String, line: Int? = nil) {
        self.path = path
        self.line = line
    }

    public static let workspace: ServerFileTarget = ServerFileTarget(path: "")

    public var isWorkspace: Bool {
        path.isEmpty
    }
}

public struct ServerFilePathMatch: Hashable, Sendable {
    public var offset: Int
    public var length: Int
    public var match: String
    public var path: String
    public var line: Int?

    public init(offset: Int, length: Int, match: String, path: String, line: Int?) {
        self.offset = offset
        self.length = length
        self.match = match
        self.path = path
        self.line = line
    }

    public var range: NSRange {
        NSRange(location: offset, length: length)
    }

    public var target: ServerFileTarget {
        ServerFileTarget(path: path, line: line)
    }
}

public enum ServerFilePaths {
    static let textPattern: String = #"(?<![\p{L}\p{N}_/.~:@\-\\])(~?(?:/[\p{L}\p{N}._\-+@%=]+)+/?)(?<!\.)(?::(\d+)(?:[:-]\d+)?)?"#

    private static func regex(_ pattern: String) -> NSRegularExpression {
        do {
            return try NSRegularExpression(pattern: pattern, options: [])
        } catch {
            preconditionFailure("bad pattern \(pattern)")
        }
    }

    static let urlPattern: String = #"https?://[^\s<>]*[^\s<>.,;:!?"'»)\]]"#

    private static let textPath = regex("(\(urlPattern))|\(textPattern)")
    private static let codePath = regex(#"^(~?(?:/[^/:\r\n\u2028\u2029`*?$|<>{}\[\]"'\\]+)+/?)(?::(\d+)(?:[:-]\d+)?)?$"#)
    private static let lineSuffix = regex(#":(\d+)(?:[:-]\d+)?$"#)
    private static let fragmentLine = regex(#"^L(\d+)(?:-L?\d+)?$"#)
    private static let scheme = regex(#"^[A-Za-z][A-Za-z0-9+.\-]*:"#)
    private static let fileExtension = regex(#"^.+\.[\p{L}\p{N}]{1,10}$"#)

    public static func find(_ text: String) -> [ServerFilePathMatch] {
        let ns = text as NSString
        return textPath.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length)).compactMap { result in
            guard result.range(at: 1).location == NSNotFound else { return nil }
            return candidate(result, in: ns, pathGroup: 2, lineGroup: 3)
        }
    }

    static func candidate(_ result: NSTextCheckingResult, in ns: NSString, pathGroup: Int, lineGroup: Int) -> ServerFilePathMatch? {
        let pathRange = result.range(at: pathGroup)
        guard pathRange.location != NSNotFound else { return nil }
        let path = ns.substring(with: pathRange)
        guard counts(path) else { return nil }
        let lineRange = result.range(at: lineGroup)
        let line = lineRange.location == NSNotFound ? nil : Int(ns.substring(with: lineRange))
        return ServerFilePathMatch(offset: result.range.location, length: result.range.length, match: ns.substring(with: result.range), path: path, line: line)
    }

    public static func code(_ content: String) -> ServerFileTarget? {
        let trimmed = content.trimmingCharacters(in: .whitespaces)
        let ns = trimmed as NSString
        guard let result = codePath.firstMatch(in: trimmed, options: [], range: NSRange(location: 0, length: ns.length)),
              result.range.location == 0, result.range.length == ns.length else { return nil }
        let path = ns.substring(with: result.range(at: 1))
        guard counts(path) else { return nil }
        let lineRange = result.range(at: 2)
        let line = lineRange.location == NSNotFound ? nil : Int(ns.substring(with: lineRange))
        return ServerFileTarget(path: path, line: line)
    }

    public static func target(_ target: String, base: String?) -> ServerFileTarget? {
        var text = target.trimmingCharacters(in: .whitespacesAndNewlines)
        var line: Int?
        if text.lowercased().hasPrefix("file://") {
            text = String(text.dropFirst("file://".count))
            guard text.hasPrefix("/") else { return nil }
        }
        if let hash = text.firstIndex(of: "#") {
            line = firstNumber(fragmentLine, String(text[text.index(after: hash)...]))
            text = String(text[..<hash])
        }
        if let question = text.firstIndex(of: "?") {
            text = String(text[..<question])
        }
        let ns = text as NSString
        if let suffix = lineSuffix.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length)), suffix.range.location > 0 {
            if line == nil {
                line = Int(ns.substring(with: suffix.range(at: 1)))
            }
            text = ns.substring(to: suffix.range.location)
        }
        guard !text.isEmpty else { return nil }
        let decoded = text.removingPercentEncoding ?? text
        if text.hasPrefix("/") || text.hasPrefix("~/") {
            return ServerFileTarget(path: decoded, line: line)
        }
        if text.hasPrefix("~") || matches(scheme, text) {
            return nil
        }
        guard let base, !base.isEmpty else { return nil }
        return ServerFileTarget(path: resolve(decoded, base: base), line: line)
    }

    static func counts(_ path: String) -> Bool {
        let segments = path.split(separator: "/", omittingEmptySubsequences: true)
        if path.hasPrefix("~") {
            return segments.count >= 2
        }
        if segments.count >= 3 { return true }
        guard segments.count == 2, let last = segments.last else { return false }
        return matches(fileExtension, String(last))
    }

    static func resolve(_ relative: String, base: String) -> String {
        var root = "/"
        var folder = base
        if base == "~" || base.hasPrefix("~/") {
            root = "~/"
            folder = String(base.dropFirst())
        }
        var parts: [String] = []
        for piece in (folder + "/" + relative).split(separator: "/", omittingEmptySubsequences: true) {
            if piece == "." { continue }
            if piece == ".." {
                if !parts.isEmpty { parts.removeLast() }
                continue
            }
            parts.append(String(piece))
        }
        return root + parts.joined(separator: "/")
    }

    private static func matches(_ re: NSRegularExpression, _ text: String) -> Bool {
        re.firstMatch(in: text, options: [], range: NSRange(location: 0, length: (text as NSString).length)) != nil
    }

    private static func firstNumber(_ re: NSRegularExpression, _ text: String) -> Int? {
        let ns = text as NSString
        guard let result = re.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length)) else { return nil }
        let range = result.range(at: 1)
        return range.location == NSNotFound ? nil : Int(ns.substring(with: range))
    }
}

public enum ServerFileLink {
    public static let scheme = "crew-file"

    public static func url(path: String, line: Int?) -> URL? {
        var text = "\(scheme)://open?path=\(FileEndpoint.encodeComponent(path))"
        if let line {
            text += "&line=\(line)"
        }
        return URL(string: text)
    }

    public static func url(_ target: ServerFileTarget) -> URL? {
        url(path: target.path, line: target.line)
    }

    public static func parse(_ url: URL) -> ServerFileTarget? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == scheme,
              parts.host?.lowercased() == "open",
              let query = parts.percentEncodedQuery else { return nil }
        var path: String?
        var line: Int?
        for pair in query.split(separator: "&") {
            let pieces = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard pieces.count == 2 else { continue }
            let value = String(pieces[1]).removingPercentEncoding
            switch pieces[0] {
            case "path": path = value
            case "line": line = value.flatMap { Int($0) }
            default: break
            }
        }
        guard let path, !path.isEmpty else { return nil }
        return ServerFileTarget(path: path, line: line)
    }
}

public enum ServerFileEndpoint {
    public static func view(socket: URL, path: String, folder: Bool = false) -> URL? {
        guard let base = FileEndpoint.httpBase(socket: socket) else { return nil }
        let suffix = folder ? "&folder=1" : ""
        return URL(string: "\(base.absoluteString)/api/fs?path=\(FileEndpoint.encodeComponent(path))\(suffix)")
    }

    public static func workspace(socket: URL) -> URL? {
        guard let base = FileEndpoint.httpBase(socket: socket) else { return nil }
        return URL(string: "\(base.absoluteString)/api/fs/workspace")
    }

    public static func raw(socket: URL, path: String, download: Bool = false) -> URL? {
        guard let base = FileEndpoint.httpBase(socket: socket) else { return nil }
        let suffix = download ? "&download=1" : ""
        return URL(string: "\(base.absoluteString)/api/fs/raw?path=\(FileEndpoint.encodeComponent(path))\(suffix)")
    }

    public static func save(socket: URL, path: String, text: String, version: String) -> URLRequest? {
        guard let url = view(socket: socket, path: path) else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        request.httpBody = try? JSONEncoder().encode(ServerFileSave(text: text, version: version))
        return request
    }
}

public struct ServerFileSave: Hashable, Sendable, Codable {
    public var text: String
    public var version: String

    public init(text: String, version: String) {
        self.text = text
        self.version = version
    }
}

public enum ServerFileKind: String, Hashable, Sendable, Decodable {
    case markdown
    case text
    case image
    case audio
    case video
    case file
    case unknown

    public init(from decoder: Decoder) throws {
        let value = try? decoder.singleValueContainer().decode(String.self)
        self = value.flatMap { ServerFileKind(rawValue: $0) } ?? .unknown
    }
}

public enum ServerFileRefusalReason: String, Hashable, Sendable, Decodable {
    case invalid
    case off
    case outside
    case denied
    case missing
    case folder
    case unreadable
    case readonly
    case changed
    case tooLarge
    case unwritable
    case unknown

    public init(from decoder: Decoder) throws {
        let value = try? decoder.singleValueContainer().decode(String.self)
        self = value.flatMap { ServerFileRefusalReason(rawValue: $0) } ?? .unknown
    }
}

public struct ServerFile: Hashable, Sendable, Decodable {
    public var path: String
    public var display: String
    public var name: String
    public var size: Int
    public var modifiedAt: String?
    public var kind: ServerFileKind
    public var mime: String
    public var raw: String
    public var text: String?
    public var truncated: Bool
    public var width: Int?
    public var height: Int?
    public var editable: Bool
    public var version: String?

    public init(path: String, display: String? = nil, name: String? = nil, size: Int = 0, modifiedAt: String? = nil, kind: ServerFileKind, mime: String = "application/octet-stream", raw: String = "", text: String? = nil, truncated: Bool = false, width: Int? = nil, height: Int? = nil, editable: Bool = false, version: String? = nil) {
        self.path = path
        self.display = display ?? path
        self.name = name ?? ServerFile.lastPart(path)
        self.size = size
        self.modifiedAt = modifiedAt
        self.kind = kind
        self.mime = mime
        self.raw = raw
        self.text = text
        self.truncated = truncated
        self.width = width
        self.height = height
        self.editable = editable
        self.version = version
    }

    private enum Keys: String, CodingKey {
        case path, display, name, size, modifiedAt, kind, mime, raw, text, truncated, width, height, editable, version
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let path = try c.decode(String.self, forKey: .path)
        let modified: String?
        if let text = try? c.decodeIfPresent(String.self, forKey: .modifiedAt) {
            modified = text
        } else if let number = try? c.decodeIfPresent(Double.self, forKey: .modifiedAt) {
            modified = String(number)
        } else {
            modified = nil
        }
        self.init(
            path: path,
            display: try? c.decodeIfPresent(String.self, forKey: .display),
            name: try? c.decodeIfPresent(String.self, forKey: .name),
            size: max(0, (try? c.decodeIfPresent(Int.self, forKey: .size)) ?? 0),
            modifiedAt: modified,
            kind: (try? c.decodeIfPresent(ServerFileKind.self, forKey: .kind)) ?? .unknown,
            mime: (try? c.decodeIfPresent(String.self, forKey: .mime)) ?? "application/octet-stream",
            raw: (try? c.decodeIfPresent(String.self, forKey: .raw)) ?? "",
            text: try? c.decodeIfPresent(String.self, forKey: .text),
            truncated: (try? c.decodeIfPresent(Bool.self, forKey: .truncated)) ?? false,
            width: try? c.decodeIfPresent(Int.self, forKey: .width),
            height: try? c.decodeIfPresent(Int.self, forKey: .height),
            editable: (try? c.decodeIfPresent(Bool.self, forKey: .editable)) ?? false,
            version: try? c.decodeIfPresent(String.self, forKey: .version)
        )
    }

    public var isPDF: Bool {
        kind == .file && mime.lowercased() == "application/pdf"
    }

    public var folder: String {
        guard let slash = path.lastIndex(of: "/") else { return path }
        let head = String(path[..<slash])
        return head.isEmpty ? "/" : head
    }

    static func lastPart(_ path: String) -> String {
        path.split(separator: "/").last.map(String.init) ?? path
    }
}

public struct ServerFileRefusal: Hashable, Sendable, Decodable {
    public var reason: ServerFileRefusalReason
    public var error: String
    public var path: String?
    public var display: String?
    public var version: String?

    public init(reason: ServerFileRefusalReason, error: String, path: String? = nil, display: String? = nil, version: String? = nil) {
        self.reason = reason
        self.error = error
        self.path = path
        self.display = display
        self.version = version
    }

    private enum Keys: String, CodingKey {
        case reason, error, path, display, version
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        self.init(
            reason: (try? c.decodeIfPresent(ServerFileRefusalReason.self, forKey: .reason)) ?? .unknown,
            error: (try? c.decodeIfPresent(String.self, forKey: .error)) ?? ServerFileText.couldNotOpen,
            path: try? c.decodeIfPresent(String.self, forKey: .path),
            display: try? c.decodeIfPresent(String.self, forKey: .display),
            version: try? c.decodeIfPresent(String.self, forKey: .version)
        )
    }
}

public enum ServerFileResponse: Hashable, Sendable, Decodable {
    case file(ServerFile)
    case folder(ServerFolder)
    case refused(ServerFileRefusal)

    private enum Keys: String, CodingKey {
        case ok, kind
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        if try c.decode(Bool.self, forKey: .ok) {
            let kind: String? = c.lenient(String.self, .kind)
            if kind == "folder" || kind == "workspace" {
                self = .folder(try ServerFolder(from: decoder))
            } else {
                self = .file(try ServerFile(from: decoder))
            }
        } else {
            self = .refused(try ServerFileRefusal(from: decoder))
        }
    }

    public static func decode(_ data: Data) -> ServerFileResponse? {
        try? JSONDecoder().decode(ServerFileResponse.self, from: data)
    }
}

public enum ServerFileSaveResult: Hashable, Sendable {
    case saved(ServerFile)
    case changed(message: String, version: String?)
    case refused(String)

    public static func of(_ data: Data) -> ServerFileSaveResult {
        switch ServerFileResponse.decode(data) {
        case .file(let file):
            return .saved(file)
        case .refused(let refusal):
            if refusal.reason == .changed {
                return .changed(message: refusal.error, version: refusal.version)
            }
            return .refused(refusal.error)
        case .folder, nil:
            return .refused(ServerFileText.notUnderstood)
        }
    }
}

public struct ServerTextLine: Hashable, Sendable {
    public static let cutMark = " …"

    public var text: String
    public var rest: String?

    public init(_ text: String, rest: String? = nil) {
        self.text = text
        self.rest = rest
    }

    public var shown: String {
        rest == nil ? text : text + ServerTextLine.cutMark
    }
}

public enum ServerFileText {
    public static let couldNotOpen = "Crew couldn’t open this file."
    public static let notUnderstood = "The server’s answer wasn’t understood. Your changes are kept; try again."
    public static let unreachable = "Crew couldn’t reach the server. Your changes are kept; try again."
    public static let lineLimit = 2000

    public static func truncatedNote(size: Int) -> String {
        "Showing the first 1 MB of \(AttachmentText.size(size))."
    }

    public static let tabWidth = 4
    private static let breaks: Set<Character> = ["\u{0B}", "\u{0C}", "\u{85}", "\u{2028}", "\u{2029}"]

    public static func lines(_ text: String, limit: Int = lineLimit) -> [ServerTextLine] {
        var parts = text.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\n" || $0 == "\r\n" || $0 == "\r" })
        if parts.count > 1, parts.last?.isEmpty == true {
            parts.removeLast()
        }
        return parts.map { part in
            let line = part.contains(where: { breaks.contains($0) }) ? String(part.map { breaks.contains($0) ? " " : $0 }) : String(part)
            guard line.count > limit else { return ServerTextLine(line) }
            let cut = line.index(line.startIndex, offsetBy: limit)
            return ServerTextLine(String(line[..<cut]), rest: String(line[cut...]))
        }
    }

    public static func columns(_ line: String) -> Int {
        var columns = 0
        for character in line {
            if character == "\t" {
                columns += tabWidth - columns % tabWidth
            } else {
                columns += character.unicodeScalars.first.map { isWide($0.value) } == true ? 2 : 1
            }
        }
        return columns
    }

    private static func isWide(_ scalar: UInt32) -> Bool {
        switch scalar {
        case 0x1100...0x115F, 0x2E80...0xA4CF, 0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE6F, 0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x2600...0x27BF, 0x1F000...0x1FAFF, 0x20000...0x3FFFD:
            return true
        default:
            return false
        }
    }

    public static func clock(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds > 0 else { return "0:00" }
        let total = Int(seconds.rounded(.down))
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
}
