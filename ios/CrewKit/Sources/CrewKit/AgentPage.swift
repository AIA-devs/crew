import Foundation

public enum AgentPageText {
    public static func status(_ line: AgentStatusLine, agent: AgentView) -> String {
        let subs = agent.subagents.filter { $0.state == .active || $0.state == .queued }.count
        guard subs > 0 else { return line.text }
        let part = AgentStatusLine.subAgents(subs)
        if line.text.hasSuffix(part) { return line.text }
        return "\(line.text) · \(part)"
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
