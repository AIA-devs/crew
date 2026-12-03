import Foundation

public struct PresenceReport: Hashable, Sendable {
    public var visible: Bool
    public var agentId: String?
    public var why: String?

    public init(visible: Bool, agentId: String?, why: String? = nil) {
        self.visible = visible
        self.agentId = agentId
        self.why = visible ? nil : why
    }
}

public struct DeskPresence: Hashable, Sendable {
    public static let idleAfter: TimeInterval = 600
    public static let hidden = "hidden"
    public static let idle = "idle"

    public private(set) var shown: Bool
    public private(set) var lastInput: Date

    public init(shown: Bool = true, now: Date) {
        self.shown = shown
        self.lastInput = now
    }

    public mutating func input(at now: Date) {
        if now > lastInput { lastInput = now }
    }

    public mutating func setShown(_ shown: Bool, at now: Date) {
        if shown && !self.shown { input(at: now) }
        self.shown = shown
    }

    public func isIdle(at now: Date) -> Bool {
        now.timeIntervalSince(lastInput) >= DeskPresence.idleAfter
    }

    public func report(agentId: String?, at now: Date) -> PresenceReport {
        if !shown { return PresenceReport(visible: false, agentId: agentId, why: DeskPresence.hidden) }
        if isIdle(at: now) { return PresenceReport(visible: false, agentId: agentId, why: DeskPresence.idle) }
        return PresenceReport(visible: true, agentId: agentId)
    }

    public func idleCheck(at now: Date) -> Date? {
        guard shown, !isIdle(at: now) else { return nil }
        return lastInput.addingTimeInterval(DeskPresence.idleAfter)
    }
}

public enum DeskBadge {
    public static func count(_ state: CrewState) -> Int {
        state.agents.reduce(0) { $0 + agent($1, messages: state.messages(for: $1.id)) }
    }

    public static func agent(_ agent: AgentView, messages: [Message]) -> Int {
        let read: Int = agent.readMessageId ?? 0
        var overlap = 0
        for message in messages.reversed() {
            guard message.id > read else { break }
            if counted(message) { overlap += 1 }
        }
        return max(0, agent.attention + agent.unread - overlap, agent.attention)
    }

    static func counted(_ message: Message) -> Bool {
        guard message.role == .agent else { return false }
        let status: String? = message.body["status"]?.stringValue
        switch message.kind {
        case .question: return status == "open"
        case .secret: return status == "pending"
        case .call: return status == "ringing" || status == "missed"
        case .text: return message.via == "event"
        default: return false
        }
    }
}
