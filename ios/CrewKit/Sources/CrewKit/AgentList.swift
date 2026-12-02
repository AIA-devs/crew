import Foundation

public enum AgentOrder {
    public static func precedes(_ a: AgentView, _ b: AgentView) -> Bool? {
        if a.pinnedAt != nil || b.pinnedAt != nil {
            guard let pa = a.pinnedAt else { return false }
            guard let pb = b.pinnedAt else { return true }
            if pa != pb { return pa > pb }
            return nil
        }
        if a.lastMessageAt != b.lastMessageAt {
            guard let la = a.lastMessageAt else { return false }
            guard let lb = b.lastMessageAt else { return true }
            return la > lb
        }
        return nil
    }

    public static func sorted(_ agents: [AgentView]) -> [AgentView] {
        let indexed: [(offset: Int, element: AgentView)] = agents.enumerated().map { ($0.offset, $0.element) }
        let ordered = indexed.sorted { lhs, rhs in
            if let first = precedes(lhs.element, rhs.element) { return first }
            return lhs.offset < rhs.offset
        }
        return ordered.map(\.element)
    }
}

public struct AgentListSections: Hashable, Sendable {
    public static let maxPinnedAvatars = 3

    public var pinned: [AgentView]
    public var rows: [AgentView]

    public init(pinned: [AgentView], rows: [AgentView]) {
        self.pinned = pinned
        self.rows = rows
    }

    public static func of(_ agents: [AgentView], maxPinned: Int = AgentListSections.maxPinnedAvatars) -> AgentListSections {
        let ordered = AgentOrder.sorted(agents)
        let pinnedIds = ordered.filter(\.isPinned).prefix(max(0, maxPinned)).map(\.id)
        let top = Set(pinnedIds)
        return AgentListSections(
            pinned: ordered.filter { top.contains($0.id) },
            rows: ordered.filter { !top.contains($0.id) }
        )
    }
}

public struct AgentStatusLine: Hashable, Sendable {
    public enum Tone: String, Hashable, Sendable {
        case wait
        case work
        case quiet
        case refresh
        case error
    }

    public var tone: Tone
    public var text: String
    public var activity: ActivityKind?

    public init(tone: Tone, text: String, activity: ActivityKind? = nil) {
        self.tone = tone
        self.text = text
        self.activity = activity
    }

    public var isActivity: Bool { activity != nil }
    public var activityTone: ActivityTone? { activity?.tone }

    public static func questions(_ count: Int) -> String {
        count == 1 ? "1 question" : "\(count) questions"
    }

    public static func subAgents(_ count: Int) -> String {
        count == 1 ? "1 sub-agent" : "\(count) sub-agents"
    }

    public static func of(_ agent: AgentView, call: CallView? = nil) -> AgentStatusLine {
        if let call, call.agentId == agent.id {
            if call.status == .active { return AgentStatusLine(tone: .work, text: "In a call") }
            if call.status == .ringing {
                return AgentStatusLine(tone: .work, text: call.direction == .outgoing ? "Calling you" : "Ringing…")
            }
        }
        let subs = agent.subagents.filter { $0.state == .active || $0.state == .queued }.count
        switch agent.status {
        case .waitingForYou:
            if agent.openQuestions > 0 {
                return AgentStatusLine(tone: .wait, text: "Needs you · \(questions(agent.openQuestions))")
            }
            return AgentStatusLine(tone: .wait, text: "Needs you")
        case .working:
            if let activity = agent.activity {
                return AgentStatusLine(tone: .work, text: activity.label, activity: activity.kind)
            }
            if subs > 0 { return AgentStatusLine(tone: .work, text: "Working · \(subAgents(subs))") }
            return AgentStatusLine(tone: .work, text: "Working")
        case .refreshing:
            return AgentStatusLine(tone: .refresh, text: "Refreshing memory")
        case .error:
            return AgentStatusLine(tone: .error, text: "Error")
        default:
            if agent.attention > 0 { return AgentStatusLine(tone: .wait, text: "Needs you") }
            return AgentStatusLine(tone: .quiet, text: "Idle")
        }
    }
}

public enum AgentProfileText {
    public static let aliasLimit = 32
    public static let personaLimit = 1500

    public static func clean(_ text: String?) -> String? {
        guard let text else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    public static func cleanAlias(_ text: String?) -> String? {
        guard let trimmed = clean(text) else { return nil }
        return trimmed.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
    }

    public static func fits(alias: String?, persona: String?) -> Bool {
        (cleanAlias(alias)?.count ?? 0) <= aliasLimit && (clean(persona)?.count ?? 0) <= personaLimit
    }
}

extension CrewState {
    public var listSections: AgentListSections {
        AgentListSections.of(agents)
    }

    public func statusLine(agentId: String) -> AgentStatusLine? {
        guard let agent = agent(agentId) else { return nil }
        return AgentStatusLine.of(agent, call: activeCall(agentId: agentId))
    }

    public var isAsleep: Bool { sleep != nil }
}
