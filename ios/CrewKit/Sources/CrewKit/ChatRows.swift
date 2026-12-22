import Foundation

public struct ChatArrival: Hashable, Sendable {
    public var mine: Bool
    public var theirs: Int

    public init(mine: Bool = false, theirs: Int = 0) {
        self.mine = mine
        self.theirs = theirs
    }

    public static func between(_ old: [TimelineItem], _ new: [TimelineItem]) -> ChatArrival {
        var newest: Int = 0
        var waiting: Set<String> = []
        for item in old {
            switch item {
            case .message(let message):
                newest = max(newest, message.id)
            case .pending(let pending):
                waiting.insert(pending.clientId)
            case .day, .typing:
                break
            }
        }
        var arrival: ChatArrival = ChatArrival()
        var mine: Int = 0
        var left: Set<String> = []
        var last: MessageRole? = nil
        for item in new {
            switch item {
            case .message(let message) where message.id > newest:
                last = message.role
                if message.role == .andrei {
                    mine += 1
                } else if message.role == .agent {
                    arrival.theirs += 1
                }
            case .pending(let pending):
                if waiting.contains(pending.clientId) {
                    left.insert(pending.clientId)
                } else {
                    arrival.mine = true
                }
            case .message, .day, .typing:
                break
            }
        }
        if last == .andrei, mine > waiting.count - left.count {
            arrival.mine = true
        }
        return arrival
    }
}

public enum ChatRowHeight {
    public static let line: Double = 22
    public static let letter: Double = 8.4
    public static let frame: Double = 20
    public static let card: Double = 220
    public static let small: Double = 48

    public static func guess(_ item: TimelineItem, width: Double) -> Double {
        switch item {
        case .day, .typing:
            return small
        case .pending(let pending):
            return bubble(pending.text, attachments: pending.attachments, width: width)
        case .message(let message):
            if message.kind == .question || message.kind == .secret { return card }
            if message.kind == .call || message.kind == .notice || message.role == .system { return small }
            return bubble(message.text ?? "", attachments: message.attachments, width: width)
        }
    }

    public static func lines(_ text: String, width: Double) -> Int {
        let room: Int = max(12, Int(width / letter))
        var lines: Int = 0
        var letters: Int = 0
        for unit in text.unicodeScalars {
            if unit == "\n" {
                lines += max(1, (letters + room - 1) / room)
                letters = 0
            } else {
                letters += 1
            }
        }
        return lines + max(1, (letters + room - 1) / room)
    }

    private static func bubble(_ text: String, attachments: [Attachment], width: Double) -> Double {
        let media: Int = attachments.filter { $0.isInlineImage || $0.isPlayableVideo }.count
        let files: Int = attachments.count - media
        var height: Double = frame + Double(files) * small
        if media > 0 {
            height += PhotoLayout.height(count: media, ratio: nil, width: min(width, PhotoLayout.floor))
        }
        if !text.isEmpty {
            height += Double(lines(text, width: width)) * line
        }
        return height
    }
}

public struct UnreadOpening: Hashable, Sendable {
    public private(set) var divider: UnreadDivider
    public private(set) var confirmed: Bool

    public init(state: CrewState, agentId: String) {
        divider = UnreadOpening.line(state, agentId: agentId)
        confirmed = state.fresh
    }

    @discardableResult
    public mutating func confirm(state: CrewState, agentId: String) -> Bool {
        guard !confirmed, state.fresh else { return false }
        confirmed = true
        let next: UnreadDivider = UnreadOpening.line(state, agentId: agentId)
        guard next != divider else { return false }
        divider = next
        return true
    }

    @discardableResult
    public mutating func regained(state: CrewState, agentId: String) -> Bool {
        divider.regained(agent: state.agent(agentId), messages: state.shownMessages(agentId: agentId))
    }

    private static func line(_ state: CrewState, agentId: String) -> UnreadDivider {
        UnreadDivider(mark: UnreadMark(agent: state.agent(agentId)), messages: state.shownMessages(agentId: agentId))
    }
}
