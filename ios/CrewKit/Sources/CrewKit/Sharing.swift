import Foundation

public struct ShareChat: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var project: String?
    public var art: URL?

    public init(id: String, name: String, project: String? = nil, art: URL? = nil) {
        self.id = id
        self.name = name
        self.project = project
        self.art = art
    }
}

public struct ShareContext: Codable, Hashable, Sendable {
    public var server: URL
    public var theme: String
    public var chats: [ShareChat]

    public init(server: URL, theme: String, chats: [ShareChat]) {
        self.server = server
        self.theme = theme
        self.chats = chats
    }

    public init?(state: CrewState, server: URL, theme: String) {
        guard state.ready else { return nil }
        let art: [String: URL] = state.artURLs(socket: server)
        let chats: [ShareChat] = state.chatList().rows.map { (item: ChatListItem) -> ShareChat in
            let project: String? = item.projectName == item.row.name || item.projectName.isEmpty ? nil : item.projectName
            return ShareChat(id: item.id, name: item.row.name, project: project, art: art[item.id])
        }
        self.init(server: server, theme: theme, chats: chats)
    }

    public var artURLs: [String: URL] {
        Dictionary(chats.compactMap { chat in chat.art.map { (chat.id, $0) } }, uniquingKeysWith: { first, _ in first })
    }

    public func chats(matching query: String) -> [ShareChat] {
        let needle = ChatListText.query(query)
        if needle.isEmpty { return chats }
        let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
        return chats.filter { chat in
            [chat.name, chat.project ?? ""].contains { $0.range(of: needle, options: options) != nil }
        }
    }
}

public struct ShareItem: Hashable, Sendable {
    public var url: URL
    public var name: String
    public var mime: String
    public var size: Int
    public var width: Int?
    public var height: Int?

    public init(url: URL, name: String, mime: String, size: Int, width: Int? = nil, height: Int? = nil) {
        self.url = url
        self.name = name
        self.mime = mime
        self.size = size
        self.width = width
        self.height = height
    }
}

public struct ShareFile: Codable, Hashable, Sendable {
    public var name: String
    public var mime: String
    public var size: Int
    public var width: Int?
    public var height: Int?
    public var stored: String

    public init(name: String, mime: String, size: Int, width: Int? = nil, height: Int? = nil, stored: String) {
        self.name = name
        self.mime = mime
        self.size = size
        self.width = width
        self.height = height
        self.stored = stored
    }
}

public struct SharePackage: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var server: URL
    public var agentId: String
    public var agentName: String
    public var text: String
    public var createdAt: Date
    public var files: [ShareFile]

    public init(id: String, server: URL, agentId: String, agentName: String, text: String, createdAt: Date, files: [ShareFile]) {
        self.id = id
        self.server = server
        self.agentId = agentId
        self.agentName = agentName
        self.text = text
        self.createdAt = createdAt
        self.files = files
    }

    public var size: Int { files.reduce(0) { $0 + $1.size } }
}

public enum ShareFileID {
    private static let prefix = "share:"

    public static func make(_ id: String, part: Int) -> String {
        "\(prefix)\(id):\(part)"
    }

    public static func parse(_ fileId: String) -> (id: String, part: Int)? {
        guard fileId.hasPrefix(prefix) else { return nil }
        let parts = fileId.dropFirst(prefix.count).split(separator: ":")
        guard parts.count == 2, let part = Int(parts[1]) else { return nil }
        return (String(parts[0]), part)
    }
}

public struct ShareEntry: Hashable, Sendable, Identifiable {
    public var package: SharePackage
    public var uploaded: [Int: Attachment]
    public var error: String?
    public var noted: Bool

    public init(package: SharePackage, uploaded: [Int: Attachment] = [:], error: String? = nil, noted: Bool = false) {
        self.package = package
        self.uploaded = uploaded
        self.error = error
        self.noted = noted
    }

    public var id: String { package.id }

    public var attachments: [Attachment] {
        package.files.enumerated().map { (part: Int, file: ShareFile) -> Attachment in
            Attachment(id: ShareFileID.make(package.id, part: part), name: file.name, mime: file.mime, size: file.size, width: file.width, height: file.height)
        }
    }

    public var outboxItem: OutboxItem {
        OutboxItem(
            clientId: package.id,
            kind: .text,
            agentId: package.agentId,
            text: package.text,
            questionId: nil,
            createdAt: package.createdAt,
            sentAt: nil,
            ackedAt: nil,
            failed: error != nil,
            error: error,
            frame: .send(agentId: package.agentId, text: package.text, clientId: package.id, replyTo: nil, attachments: []),
            attachments: attachments
        )
    }

    public func step(_ reply: ShareReply) -> ShareStep {
        let parts = Array(package.files.indices)
        switch reply {
        case .share(let status):
            switch status.state {
            case .sent: return .finished
            case .failed: return .failed(status.error ?? ShareReply.unclear)
            case .unknown, .waiting: return .submit(parts: parts.filter { status.files[$0] == nil }, message: true)
            }
        case .older:
            let missing = parts.filter { uploaded[$0] == nil }
            if missing.isEmpty { return .handOver(parts.compactMap { uploaded[$0] }) }
            return .submit(parts: missing, message: false)
        case .refused(let error): return .failed(error)
        case .trouble: return .later
        }
    }
}

public struct ShareStatus: Hashable, Sendable {
    public enum State: String, Hashable, Sendable {
        case unknown
        case waiting
        case sent
        case failed
    }

    public var state: State
    public var files: [Int: Attachment]
    public var error: String?

    public init(state: State, files: [Int: Attachment] = [:], error: String? = nil) {
        self.state = state
        self.files = files
        self.error = error
    }

    public init?(json: JSONValue?) {
        guard let json, let raw = json["state"]?.stringValue, let state = State(rawValue: raw) else { return nil }
        var files: [Int: Attachment] = [:]
        if case .object(let list)? = json["files"] {
            for (key, value) in list {
                if let part = Int(key), let file = Attachment(json: value) {
                    files[part] = file
                }
            }
        }
        self.init(state: state, files: files, error: json["error"]?.stringValue)
    }
}

public enum ShareReply: Hashable, Sendable {
    case share(ShareStatus)
    case older
    case refused(String)
    case trouble

    static let unclear = "Crew did not say why"

    public static func parse(status: Int, body: Data) -> ShareReply {
        let json = try? JSONDecoder().decode(JSONValue.self, from: body)
        let ok = json?["ok"]?.boolValue
        if status == 200, ok == true {
            if let share = ShareStatus(json: json?["share"]) { return .share(share) }
            return Attachment(json: json?["file"]) == nil ? .trouble : .older
        }
        guard ok == false else { return .trouble }
        if status == 404 { return .older }
        guard (400..<500).contains(status) || status == 507 else { return .trouble }
        let error = json?["error"]?.stringValue ?? ""
        return .refused(error.isEmpty ? unclear : error)
    }

    public static func settled(_ replies: [ShareReply]) -> ShareReply? {
        let decisive: [ShareReply] = replies.filter { (reply: ShareReply) -> Bool in
            switch reply {
            case .share(let status): return status.state == .sent || status.state == .failed
            case .refused: return true
            case .older, .trouble: return false
            }
        }
        return decisive.first { if case .share = $0 { return true } else { return false } } ?? decisive.first
    }
}

public enum ShareStep: Hashable, Sendable {
    case finished
    case submit(parts: [Int], message: Bool)
    case handOver([Attachment])
    case failed(String)
    case later
}

public enum ShareRetry {
    public static let life: TimeInterval = 24 * 3600
    public static let noteAfter: TimeInterval = 15 * 60

    public static func delay(age: TimeInterval) -> TimeInterval? {
        if age < 600 { return 60 }
        if age < 3600 { return 300 }
        return age < life ? 1800 : nil
    }
}

public enum ShareEndpoint {
    public static func upload(package: SharePackage, part: Int) -> URL? {
        guard package.files.indices.contains(part), let url = FileEndpoint.upload(socket: package.server, agentId: package.agentId, name: package.files[part].name) else { return nil }
        return URL(string: "\(url.absoluteString)&share=\(FileEndpoint.encodeComponent(package.id))&part=\(part)")
    }

    public static func message(socket: URL) -> URL? {
        FileEndpoint.httpBase(socket: socket).flatMap { URL(string: "\($0.absoluteString)/api/share") }
    }

    public static func status(socket: URL, id: String) -> URL? {
        message(socket: socket).flatMap { URL(string: "\($0.absoluteString)?id=\(FileEndpoint.encodeComponent(id))") }
    }

    public static func body(_ package: SharePackage) -> Data? {
        struct Body: Encodable {
            let id: String
            let agentId: String
            let text: String
            let files: Int
        }
        return try? JSONEncoder().encode(Body(id: package.id, agentId: package.agentId, text: package.text, files: package.files.count))
    }
}

public enum ShareText {
    public static func link(_ url: String, title: String?) -> String {
        let name = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty || name.contains(url) || url.contains(name) ? url : "\(name)\n\(url)"
    }

    public static func message(words: String, shared: [String]) -> String {
        var parts: [String] = []
        for part in [words] + shared {
            let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty || parts.contains(where: { $0.contains(trimmed) }) { continue }
            parts.append(trimmed)
        }
        return parts.joined(separator: "\n\n")
    }

    public static func fileName(suggested: String?, file: String, ext: String?) -> String {
        let plain = { (text: String) -> String in
            text.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let name = plain(suggested ?? "")
        let wanted = (ext ?? "").lowercased()
        let base = name.isEmpty ? plain(file) : name
        if base.isEmpty { return wanted.isEmpty ? "file" : "file.\(wanted)" }
        let current = AudioFiles.fileExtension(base)
        if wanted.isEmpty || current == wanted || (!current.isEmpty && name.isEmpty) { return base }
        return "\(base).\(wanted)"
    }
}

public struct ShareStore: Sendable {
    public static let stagingLife: TimeInterval = 24 * 3600

    public let root: URL

    public init(root: URL) {
        self.root = root
    }

    private var contextURL: URL { root.appendingPathComponent("context.json") }
    public var shares: URL { root.appendingPathComponent("Shares", isDirectory: true) }
    public var staging: URL { root.appendingPathComponent("Staging", isDirectory: true) }

    public func context() -> ShareContext? {
        read(ShareContext.self, contextURL)
    }

    public func setContext(_ context: ShareContext?) {
        if let context {
            write(context, contextURL)
        } else {
            remove(contextURL)
        }
    }

    public func makeStaging() throws -> URL {
        let folder = staging.appendingPathComponent(ClientID.make(), isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    public func commit(server: URL, chat: ShareChat, text: String, items: [ShareItem], now: Date) throws -> [SharePackage] {
        let manager = FileManager.default
        let size = AttachmentLimits.maxPerMessage
        let groups: [[ShareItem]] = items.isEmpty ? [[]] : stride(from: 0, to: items.count, by: size).map { Array(items[$0..<min($0 + size, items.count)]) }
        var packages: [SharePackage] = []
        for (index, group) in groups.enumerated() {
            let id = ClientID.make()
            let open = shares.appendingPathComponent(".\(id)", isDirectory: true)
            try manager.createDirectory(at: open, withIntermediateDirectories: true)
            var files: [ShareFile] = []
            for (part, item) in group.enumerated() {
                let ext = AudioFiles.fileExtension(item.name)
                let stored = ext.isEmpty ? "file-\(part)" : "file-\(part).\(ext)"
                try manager.moveItem(at: item.url, to: open.appendingPathComponent(stored))
                files.append(ShareFile(name: item.name, mime: item.mime, size: item.size, width: item.width, height: item.height, stored: stored))
            }
            let package = SharePackage(id: id, server: server, agentId: chat.id, agentName: chat.name, text: index == 0 ? text : "", createdAt: now.addingTimeInterval(Double(index) / 1000), files: files)
            try ShareStore.encoder.encode(package).write(to: open.appendingPathComponent("share.json"), options: .atomic)
            packages.append(package)
        }
        for package in packages {
            try manager.moveItem(at: shares.appendingPathComponent(".\(package.id)", isDirectory: true), to: folder(package.id))
        }
        return packages
    }

    public func entries() -> [ShareEntry] {
        names(shares).filter { !$0.hasPrefix(".") }.compactMap { entry($0) }.sorted { ($0.package.createdAt, $0.id) < ($1.package.createdAt, $1.id) }
    }

    public func entry(_ id: String) -> ShareEntry? {
        guard var package = read(SharePackage.self, folder(id).appendingPathComponent("share.json")) else { return nil }
        package.id = id
        var uploaded: [Int: Attachment] = [:]
        for part in package.files.indices {
            uploaded[part] = read(Attachment.self, uploadedURL(id, part: part))
        }
        let error = read([String].self, errorURL(id))?.first
        return ShareEntry(package: package, uploaded: uploaded, error: error, noted: FileManager.default.fileExists(atPath: notedURL(id).path))
    }

    public func file(_ package: SharePackage, part: Int) -> URL? {
        guard package.files.indices.contains(part) else { return nil }
        let url = folder(package.id).appendingPathComponent(package.files[part].stored)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    public func file(id fileId: String) -> URL? {
        guard let (id, part) = ShareFileID.parse(fileId), let entry = entry(id) else { return nil }
        return file(entry.package, part: part)
    }

    public func message(_ package: SharePackage) -> URL? {
        guard let body = ShareEndpoint.body(package) else { return nil }
        let url = folder(package.id).appendingPathComponent("message.json")
        return (try? body.write(to: url, options: .atomic)) == nil ? nil : url
    }

    public func setUploaded(_ id: String, part: Int, file: Attachment) {
        guard exists(id) else { return }
        write(file, uploadedURL(id, part: part))
    }

    public func setError(_ id: String, _ error: String?) {
        guard exists(id) else { return }
        if let error {
            write([error], errorURL(id))
        } else {
            remove(errorURL(id))
        }
    }

    public func setNoted(_ id: String) {
        guard exists(id) else { return }
        write([true], notedURL(id))
    }

    public func renew(_ id: String) -> ShareEntry? {
        guard let entry = entry(id) else { return nil }
        let next = ClientID.make()
        guard (try? FileManager.default.moveItem(at: folder(id), to: folder(next))) != nil else { return nil }
        for part in entry.package.files.indices {
            remove(uploadedURL(next, part: part))
        }
        remove(errorURL(next))
        return self.entry(next)
    }

    public func remove(_ id: String) {
        remove(folder(id))
    }

    public func clean(now: Date) {
        for folder in names(staging).map({ staging.appendingPathComponent($0) }) + names(shares).filter({ $0.hasPrefix(".") }).map({ shares.appendingPathComponent($0) }) {
            let changed = (try? FileManager.default.attributesOfItem(atPath: folder.path))?[.modificationDate] as? Date
            if let changed, now.timeIntervalSince(changed) < ShareStore.stagingLife { continue }
            remove(folder)
        }
    }

    private static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        return encoder
    }

    private func folder(_ id: String) -> URL {
        shares.appendingPathComponent(id, isDirectory: true)
    }

    private func uploadedURL(_ id: String, part: Int) -> URL {
        folder(id).appendingPathComponent("uploaded-\(part).json")
    }

    private func errorURL(_ id: String) -> URL {
        folder(id).appendingPathComponent("error.json")
    }

    private func notedURL(_ id: String) -> URL {
        folder(id).appendingPathComponent("noted.json")
    }

    private func exists(_ id: String) -> Bool {
        FileManager.default.fileExists(atPath: folder(id).path)
    }

    private func names(_ folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }

    private func remove(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    private func read<T: Decodable>(_ type: T.Type, _ url: URL) -> T? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try? decoder.decode(type, from: data)
    }

    private func write<T: Encodable>(_ value: T, _ url: URL) {
        guard let data = try? ShareStore.encoder.encode(value) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }
}
