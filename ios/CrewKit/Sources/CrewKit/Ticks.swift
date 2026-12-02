import Foundation

public enum TickState: String, Hashable, Sendable, CaseIterable {
    case pending
    case notDelivered
    case sent
    case delivered
    case read

    public var shownInBubble: TickState? {
        switch self {
        case .pending, .notDelivered: return self
        case .sent, .delivered, .read: return nil
        }
    }
}

public enum Ticks {
    public static func state(of item: OutboxItem) -> TickState {
        if item.failed { return .notDelivered }
        if item.ackedAt != nil { return .sent }
        return .pending
    }

    public static func state(messageId: Int, deliveredUpTo: Int?, readUpTo: Int?) -> TickState {
        if let readUpTo, messageId <= readUpTo { return .read }
        if let deliveredUpTo, messageId <= deliveredUpTo { return .delivered }
        return .sent
    }

    public static func carriesTicks(_ message: Message) -> Bool {
        switch message.kind {
        case .text:
            return message.role == .andrei && !message.isCallText
        case .question:
            guard let card = message.question, !card.isOpen, card.answer != nil else { return false }
            return message.body["closedBy"]?.stringValue != "chat"
        default:
            return false
        }
    }
}

extension OutboxItem {
    public var tick: TickState { Ticks.state(of: self) }
}

extension CrewState {
    public func tick(for message: Message) -> TickState? {
        guard Ticks.carriesTicks(message) else { return nil }
        let owner = agent(message.agentId)
        return Ticks.state(messageId: message.id, deliveredUpTo: owner?.deliveredUpTo, readUpTo: owner?.readUpTo)
    }

    public func tick(for item: OutboxItem) -> TickState {
        item.tick
    }
}
