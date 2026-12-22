import Foundation

public struct DraftFile: Codable, Hashable, Sendable {
    public static let keep: TimeInterval = 6 * 24 * 60 * 60
    public static let previewLimit: Int = 256 * 1024

    public var file: Attachment
    public var preview: Data?
    public var readyAt: Date

    public init(file: Attachment, preview: Data? = nil, readyAt: Date) {
        self.file = file
        self.preview = preview
        self.readyAt = readyAt
    }
}

public struct ChatDraft: Codable, Hashable, Sendable {
    public var text: String
    public var reply: ReplyRef?
    public var files: [DraftFile]

    public init(text: String = "", reply: ReplyRef? = nil, files: [DraftFile] = []) {
        self.text = text
        self.reply = reply
        self.files = files
    }

    public var isEmpty: Bool { text.isEmpty && reply == nil && files.isEmpty }
}

public struct PendingSend: Codable, Hashable, Sendable {
    public var clientId: String
    public var agentId: String
    public var text: String
    public var replyToId: Int?
    public var reply: ReplyRef?
    public var attachments: [Attachment]
    public var createdAt: Date
    public var failed: Bool
    public var error: String?
    public var todo: Bool?

    public init(clientId: String, agentId: String, text: String, replyToId: Int? = nil, reply: ReplyRef? = nil, attachments: [Attachment] = [], createdAt: Date, failed: Bool = false, error: String? = nil, todo: Bool? = nil) {
        self.clientId = clientId
        self.agentId = agentId
        self.text = text
        self.replyToId = replyToId
        self.reply = reply
        self.attachments = attachments
        self.createdAt = createdAt
        self.failed = failed
        self.error = error
        self.todo = todo
    }

    public init?(_ item: OutboxItem) {
        if item.kind == .todo, item.ackedAt == nil {
            self.init(clientId: item.clientId, agentId: "", text: item.text, createdAt: item.createdAt, failed: item.failed, error: item.error, todo: true)
            return
        }
        guard item.kind == .text, item.ackedAt == nil, case .send(let agentId, let text, let clientId, let replyTo, _) = item.frame else { return nil }
        self.init(clientId: clientId, agentId: agentId, text: text, replyToId: replyTo, reply: item.replyTo, attachments: item.attachments, createdAt: item.createdAt, failed: item.failed, error: item.error)
    }
}

public struct ServerDrafts: Codable, Hashable, Sendable {
    public var chats: [String: ChatDraft]
    public var pending: [PendingSend]

    public init(chats: [String: ChatDraft] = [:], pending: [PendingSend] = []) {
        self.chats = chats
        self.pending = pending
    }

    public var isEmpty: Bool { chats.isEmpty && pending.isEmpty }

    public static func collect(texts: ComposerDrafts, replies: ReplyTargets, uploads: AttachmentDrafts, outbox: [OutboxItem], sending: [PendingSend] = []) -> ServerDrafts {
        var chats: [String: ChatDraft] = [:]
        for (agentId, text) in texts.texts {
            chats[agentId, default: ChatDraft()].text = text
        }
        for (agentId, reply) in replies.byAgent {
            chats[agentId, default: ChatDraft()].reply = reply
        }
        for draft in uploads.all where draft.state == .ready {
            guard let file = draft.file, let readyAt = draft.readyAt else { continue }
            let preview: Data? = (draft.preview?.count ?? 0) <= DraftFile.previewLimit ? draft.preview : nil
            chats[draft.agentId, default: ChatDraft()].files.append(DraftFile(file: file, preview: preview, readyAt: readyAt))
        }
        let known = Set(outbox.map(\.clientId))
        let pending = outbox.compactMap(PendingSend.init) + sending.filter { !known.contains($0.clientId) }
        return ServerDrafts(chats: chats.filter { !$0.value.isEmpty }, pending: pending)
    }

    public func restorable(now: Date) -> ServerDrafts {
        var chats: [String: ChatDraft] = [:]
        for (agentId, chat) in self.chats {
            var kept = chat
            kept.files = chat.files.filter { now.timeIntervalSince($0.readyAt) < DraftFile.keep }
            if !kept.isEmpty { chats[agentId] = kept }
        }
        return ServerDrafts(chats: chats, pending: pending)
    }
}

public struct SavedDrafts: Codable, Hashable, Sendable {
    public static let currentVersion = 1

    public var version: Int
    public var servers: [String: ServerDrafts]

    public init(servers: [String: ServerDrafts] = [:]) {
        self.version = SavedDrafts.currentVersion
        self.servers = servers
    }

    public func drafts(for server: String) -> ServerDrafts {
        servers[server] ?? ServerDrafts()
    }

    public mutating func set(_ drafts: ServerDrafts, for server: String) {
        servers[server] = drafts.isEmpty ? nil : drafts
    }
}

public final class DraftStore: @unchecked Sendable {
    public static let fileName = "crew-drafts.json"

    public let url: URL
    private let queue = DispatchQueue(label: "crew.drafts", qos: .utility)

    public init(url: URL) {
        self.url = url
    }

    public convenience init(directory: URL, fileName: String = DraftStore.fileName) {
        self.init(url: directory.appendingPathComponent(fileName))
    }

    public static func applicationSupport() -> DraftStore? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        return DraftStore(directory: base.appendingPathComponent("Crew", isDirectory: true))
    }

    public static func encode(_ drafts: SavedDrafts) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(drafts)
    }

    public static func decode(_ data: Data) throws -> SavedDrafts {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try decoder.decode(SavedDrafts.self, from: data)
    }

    public func load() -> SavedDrafts {
        queue.sync {
            guard let data = try? Data(contentsOf: url), let saved = try? DraftStore.decode(data), saved.version == SavedDrafts.currentVersion else { return SavedDrafts() }
            return saved
        }
    }

    public func save(_ drafts: SavedDrafts) {
        queue.sync { write(drafts) }
    }

    public func saveLater(_ drafts: SavedDrafts) {
        queue.async { self.write(drafts) }
    }

    private func write(_ drafts: SavedDrafts) {
        if drafts.servers.isEmpty {
            try? FileManager.default.removeItem(at: url)
            return
        }
        guard let data = try? DraftStore.encode(drafts) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }
}
