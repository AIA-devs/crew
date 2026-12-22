import Foundation

public struct CachedCrew: Codable, Hashable, Sendable {
    public static let currentVersion = 1
    public static let messageLimit = 200

    public var version: Int
    public var server: String?
    public var savedAt: Date
    public var agents: [AgentView]
    public var voices: [VoiceView]
    public var messages: [String: [Message]]
    public var sleep: SleepState?
    public var inbox: [InboxItem]?
    public var archived: [ArchivedAgent]?
    public var newAgent: NewAgentInfo?
    public var usage: [UsageMeter]?
    public var todos: [TodoItem]?
    public var syncedAt: String?

    public init(state: CrewState, server: String? = nil, savedAt: Date = Date(), limit: Int = CachedCrew.messageLimit) {
        self.version = CachedCrew.currentVersion
        self.server = server
        self.savedAt = savedAt
        self.agents = state.agents
        self.voices = state.voices
        var lists: [String: [Message]] = [:]
        for (agentId, list) in state.messages {
            lists[agentId] = Array(list.suffix(max(0, limit)))
        }
        self.messages = lists
        self.sleep = state.sleep
        self.inbox = state.inbox
        self.archived = state.archived
        self.newAgent = state.newAgent
        self.usage = state.usage
        self.todos = state.todos
        self.syncedAt = state.syncedAt
    }

    public func restored() -> CrewState {
        var state = CrewState()
        state.apply(.snapshot(agents: agents, messages: messages, sleep: sleep, inbox: inbox, archived: archived, newAgent: newAgent, usage: usage, todos: todos))
        state.apply(.voices(voices))
        state.connection = .connecting
        state.syncedAt = syncedAt
        return state
    }
}

public struct SnapshotStore: Sendable {
    public static let fileName = "crew-snapshot.json"

    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    public init(directory: URL, fileName: String = SnapshotStore.fileName) {
        self.url = directory.appendingPathComponent(fileName)
    }

    public static func applicationSupport() -> SnapshotStore? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        return SnapshotStore(directory: base.appendingPathComponent("Crew", isDirectory: true))
    }

    public static func encode(_ cache: CachedCrew) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(cache)
    }

    public static func decode(_ data: Data) throws -> CachedCrew {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try decoder.decode(CachedCrew.self, from: data)
    }

    public func save(_ state: CrewState, server: String? = nil, now: Date = Date()) throws {
        guard state.ready else { return }
        let data = try SnapshotStore.encode(CachedCrew(state: state, server: server, savedAt: now))
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    public func loadCache() -> CachedCrew? {
        guard let data = try? Data(contentsOf: url), let cache = try? SnapshotStore.decode(data) else { return nil }
        guard cache.version == CachedCrew.currentVersion else { return nil }
        return cache
    }

    public func lastServer() -> String? {
        struct Saved: Decodable {
            var server: String?
        }
        guard let data = try? Data(contentsOf: url), let saved = try? JSONDecoder().decode(Saved.self, from: data) else { return nil }
        return saved.server
    }

    public func load(server: String? = nil) -> CrewState? {
        guard let cache = loadCache() else { return nil }
        if let server, let saved = cache.server, saved != server { return nil }
        return cache.restored()
    }

    public func clear() {
        try? FileManager.default.removeItem(at: url)
    }
}
