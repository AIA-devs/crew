import Foundation

public enum RoomArrangement: String, Hashable, Sendable {
    case columns
    case rows
    case strip

    public static let columnsFrom: Double = 720
    public static let rowsFrom: Double = 480

    public static func of(width: Double) -> RoomArrangement {
        if width >= columnsFrom { return .columns }
        if width >= rowsFrom { return .rows }
        return .strip
    }
}

public enum RoomTileKind: String, Hashable, Sendable {
    case seat
    case agent
    case task
    case server
}

public enum RoomGroupId: String, Hashable, Sendable {
    case left
    case here
    case servers
}

public struct RoomOnLine: Hashable, Sendable {
    public var agentId: String
    public var name: String
    public var server: String?
    public var look: Look?

    public init(agentId: String, name: String, server: String? = nil, look: Look? = nil) {
        self.agentId = agentId
        self.name = name
        self.server = server
        self.look = look
    }
}

public struct RoomTaskEntry: Hashable, Sendable {
    public static let maxShown = 6

    public var threadId: String
    public var title: String
    public var tone: SubTone
    public var agentId: String
    public var owner: String
    public var at: Date?

    public init(threadId: String, title: String, tone: SubTone, agentId: String, owner: String, at: Date?) {
        self.threadId = threadId
        self.title = title
        self.tone = tone
        self.agentId = agentId
        self.owner = owner
        self.at = at
    }

    public static func of(_ agents: [AgentView], waiting: Set<String> = []) -> [RoomTaskEntry] {
        let tasks: [RoomTaskEntry] = agents.flatMap { agent in
            agent.subagents.filter { $0.callable == true }.map { sub in
                RoomTaskEntry(threadId: sub.id, title: sub.title.isEmpty ? sub.id : sub.title, tone: SubTone.of(sub, waiting: waiting.contains(sub.id)), agentId: agent.id, owner: agent.name, at: sub.activityAt.flatMap(CrewDate.parse))
            }
        }
        return tasks.enumerated().sorted { lhs, rhs in
            let a: Date = lhs.element.at ?? .distantPast
            let b: Date = rhs.element.at ?? .distantPast
            return a == b ? lhs.offset < rhs.offset : a > b
        }.map(\.element)
    }
}

public struct RoomInput: Sendable {
    public var room: [RoomSeat]?
    public var onLine: RoomOnLine
    public var agents: [AgentView]
    public var busy: Set<String>
    public var tasks: [RoomTaskEntry]
    public var servers: [EnvironmentChoice]
    public var current: String?
    public var movedAt: Date?
    public var joining: Bool
    public var pending: String?
    public var locked: Bool
    public var presenting: String?
    public var reports: Set<String>
    public var now: Date

    public init(room: [RoomSeat]?, onLine: RoomOnLine, agents: [AgentView] = [], busy: Set<String> = [], tasks: [RoomTaskEntry] = [], servers: [EnvironmentChoice] = [], current: String? = nil, movedAt: Date? = nil, joining: Bool = false, pending: String? = nil, locked: Bool = false, presenting: String? = nil, reports: Set<String> = [], now: Date) {
        self.room = room
        self.onLine = onLine
        self.agents = agents
        self.busy = busy
        self.tasks = tasks
        self.servers = servers
        self.current = current
        self.movedAt = movedAt
        self.joining = joining
        self.pending = pending
        self.locked = locked
        self.presenting = presenting
        self.reports = reports
        self.now = now
    }

    public static func busy(_ calls: [String: CallView], own: Set<String>) -> Set<String> {
        Set(calls.values.filter { $0.status == .active && !own.contains($0.id) }.map(\.agentId))
    }
}

public struct RoomTile: Hashable, Sendable, Identifiable {
    public var key: String
    public var kind: RoomTileKind
    public var who: String?
    public var agentId: String?
    public var name: String
    public var look: Look?
    public var local: Bool
    public var caption: String
    public var brief: String
    public var place: String?
    public var owner: String?
    public var dot: StatusDot?
    public var tone: SubTone?
    public var label: String
    public var to: SwitchTarget
    public var press: Bool = false
    public var pending: Bool = false
    public var dim: Bool = false
    public var hand: Bool = false
    public var busy: Bool = false

    public var id: String { key }

    public func caption(in arrangement: RoomArrangement) -> String {
        if pending { return "joining…" }
        return arrangement == .strip ? brief : caption
    }
}

public struct RoomLarge: Hashable, Sendable {
    public var key: String
    public var who: String
    public var agentId: String
    public var remote: Bool
    public var name: String
    public var look: Look?
    public var task: String?
    public var server: String?
    public var model: String?
    public var joining: Bool

    public var under: String {
        [task == nil ? nil : "task", server, model].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

public struct RoomGroup: Hashable, Sendable, Identifiable {
    public var id: RoomGroupId
    public var heading: String
    public var tiles: [RoomTile]
}

public struct RoomLayout: Hashable, Sendable {
    public var label: String?
    public var count: Int
    public var large: RoomLarge
    public var groups: [RoomGroup]

    public var countText: String { "\(count) in the room" }

    public var tiles: [RoomTile] { groups.flatMap(\.tiles) }

    public func tile(_ key: String?) -> RoomTile? {
        guard let key else { return nil }
        return tiles.first { $0.key == key }
    }

    public static func focus(after focused: String?, before: RoomLayout?, now: RoomLayout) -> String? {
        guard let focused else { return nil }
        if now.tile(focused) != nil { return focused }
        guard let before, before.large.who != now.large.who else { return nil }
        return now.tiles.first { $0.kind == .seat && $0.who == before.large.who }?.key
    }
}

public enum RoomText {
    public static let minutesFrom: TimeInterval = 600

    public static func ago(_ at: Date, now: Date) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(at)))
        if TimeInterval(seconds) >= minutesFrom { return "\(seconds / 60) min" }
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    public static func leftAgo(_ at: Date?, now: Date) -> String {
        guard let at else { return "left" }
        return "left \(ago(at, now: now)) ago"
    }

    public static func inAnotherCall() -> String { "in another call" }
}
