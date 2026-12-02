import Foundation

public enum AgentPageText {
    public static func status(_ line: AgentStatusLine, agent: AgentView) -> String {
        line.text + statusTail(line, agent: agent)
    }

    public static func statusTail(_ line: AgentStatusLine, agent: AgentView) -> String {
        let subs = agent.subagents.filter { $0.state == .active || $0.state == .queued }.count
        guard subs > 0 else { return "" }
        let part = AgentStatusLine.subAgents(subs)
        if line.text.hasSuffix(part) { return "" }
        return " · \(part)"
    }

    public static func age(_ iso: String, now: Date, calendar: Calendar) -> String {
        let short = ChatDay.relativeShort(iso, now: now, calendar: calendar)
        if short.isEmpty { return "" }
        if short == "now" { return "just now" }
        if short.hasSuffix(" min") || short.hasSuffix(" h") { return "\(short) ago" }
        return "since \(short)"
    }

    public static func completed(_ count: Int) -> String {
        "Completed · \(count)"
    }

    public static func activeSubAgents(_ count: Int) -> String {
        "\(count) active"
    }
}

public struct ProfileDraft: Hashable, Sendable {
    public static let countFrom = 1200

    public var name: String
    public var character: String

    public init(name: String = "", character: String = "") {
        self.name = name
        self.character = character
    }

    public init(agent: AgentView) {
        self.name = agent.alias ?? ""
        self.character = agent.persona ?? ""
    }

    public var alias: String? { AgentProfileText.cleanAlias(name) }
    public var persona: String? { AgentProfileText.clean(character) }
    public var nameTooLong: Bool { (alias?.count ?? 0) > AgentProfileText.aliasLimit }
    public var characterTooLong: Bool { (persona?.count ?? 0) > AgentProfileText.personaLimit }
    public var fits: Bool { AgentProfileText.fits(alias: name, persona: character) }

    public func isSaved(in agent: AgentView) -> Bool {
        alias == AgentProfileText.cleanAlias(agent.alias) && persona == AgentProfileText.clean(agent.persona)
    }

    public func save(for agent: AgentView, online: Bool) -> ProfileSave {
        if isSaved(in: agent) { return .close }
        if let problem { return .tooLong(problem) }
        guard online else { return .offline }
        return .send(alias: alias, persona: persona)
    }

    public func canSave(for agent: AgentView, online: Bool) -> Bool {
        switch save(for: agent, online: online) {
        case .close, .send: return true
        case .tooLong, .offline: return false
        }
    }

    public var characterCount: String? {
        let count = character.count
        guard count >= ProfileDraft.countFrom else { return nil }
        return "\(count) / \(AgentProfileText.personaLimit)"
    }

    public var problem: String? {
        if nameTooLong { return "The name can be up to \(AgentProfileText.aliasLimit) characters." }
        if characterTooLong { return "The character can be up to \(AgentProfileText.personaLimit) characters." }
        return nil
    }
}

public enum ProfileSave: Hashable, Sendable {
    case close
    case send(alias: String?, persona: String?)
    case tooLong(String)
    case offline
}

public struct AgendaRemovals: Hashable, Sendable {
    public static let confirmWindow: TimeInterval = 6

    public private(set) var sentAt: [String: Date]

    public init() {
        self.sentAt = [:]
    }

    public var isEmpty: Bool { sentAt.isEmpty }

    public func isPending(_ itemId: String) -> Bool {
        sentAt[itemId] != nil
    }

    public var deadline: Date? {
        sentAt.values.min().map { $0.addingTimeInterval(AgendaRemovals.confirmWindow) }
    }

    @discardableResult
    public mutating func begin(_ itemId: String, at now: Date) -> Bool {
        guard sentAt[itemId] == nil else { return false }
        sentAt[itemId] = now
        return true
    }

    public mutating func confirm(_ agenda: [AgendaItem]) {
        guard !sentAt.isEmpty else { return }
        let open: Set<String> = Set(agenda.map(\.id))
        sentAt = sentAt.filter { open.contains($0.key) }
    }

    @discardableResult
    public mutating func expire(now: Date) -> [String] {
        let late: [String] = sentAt.filter { now.timeIntervalSince($0.value) >= AgendaRemovals.confirmWindow }.map(\.key).sorted()
        for id in late {
            sentAt[id] = nil
        }
        return late
    }
}
