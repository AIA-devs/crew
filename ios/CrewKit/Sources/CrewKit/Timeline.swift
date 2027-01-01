import Foundation

public struct DayPill: Hashable, Sendable, Identifiable {
    public var key: String
    public var label: String

    public init(key: String, label: String) {
        self.key = key
        self.label = label
    }

    public var id: String { "d\(key)" }
}

public enum TimelineItem: Hashable, Sendable, Identifiable {
    case day(DayPill)
    case message(Message)
    case pending(OutboxItem)
    case typing

    public var id: String {
        switch self {
        case .day(let pill): return pill.id
        case .message(let message): return ChatDay.messageId(message.id)
        case .pending(let item): return "p\(item.clientId)"
        case .typing: return "typing"
        }
    }
}

public enum ChatDay {
    public static let months: [String] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

    public static func messageId(_ id: Int) -> String {
        "m\(id)"
    }

    public static func key(_ date: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return "\(parts.year ?? 0)-\(parts.month ?? 0)-\(parts.day ?? 0)"
    }

    public static func daysBetween(_ date: Date, and now: Date, calendar: Calendar) -> Int {
        let from = calendar.startOfDay(for: date)
        let to = calendar.startOfDay(for: now)
        return calendar.dateComponents([.day], from: from, to: to).day ?? 0
    }

    public static func label(_ date: Date, now: Date, calendar: Calendar) -> String {
        let diff = daysBetween(date, and: now, calendar: calendar)
        if diff == 0 { return "Today" }
        if diff == 1 { return "Yesterday" }
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        let nowYear = calendar.component(.year, from: now)
        let month = months[max(0, min(11, (parts.month ?? 1) - 1))]
        let day = parts.day ?? 1
        if parts.year == nowYear { return "\(month) \(day)" }
        return "\(month) \(day), \(parts.year ?? nowYear)"
    }

    public static func listTime(_ date: Date?, now: Date, calendar: Calendar) -> String {
        guard let date else { return "" }
        let diff = daysBetween(date, and: now, calendar: calendar)
        if diff <= 0 { return clock(date, calendar: calendar) }
        if diff == 1 { return "Yesterday" }
        if diff < 7 {
            let weekday = calendar.component(.weekday, from: date)
            let names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
            return names[max(0, min(6, weekday - 1))]
        }
        let parts = calendar.dateComponents([.month, .day], from: date)
        return "\(String(months[max(0, min(11, (parts.month ?? 1) - 1))].prefix(3))) \(parts.day ?? 1)"
    }

    public static func clock(_ date: Date?, calendar: Calendar) -> String {
        guard let date else { return "" }
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    public static func duration(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded()))
        let h = total / 3600
        let m = (total % 3600) / 60
        let s = total % 60
        if h > 0 { return String(format: "%d:%02d:%02d", h, m, s) }
        return String(format: "%d:%02d", m, s)
    }

    public static func relativeShort(_ iso: String?, now: Date, calendar: Calendar) -> String {
        guard let iso, let date = CrewDate.parse(iso) else { return "" }
        let seconds = max(0, Int(now.timeIntervalSince(date).rounded()))
        if seconds < 45 { return "now" }
        let minutes = Int((Double(seconds) / 60).rounded())
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        if hours < 24 { return "\(hours) h" }
        let parts = calendar.dateComponents([.month, .day], from: date)
        return "\(String(months[max(0, min(11, (parts.month ?? 1) - 1))].prefix(3))) \(parts.day ?? 1)"
    }
}

extension CrewState {
    public static let typingWindow: TimeInterval = 10 * 60

    public func shownMessages(agentId: String) -> [Message] {
        messages(for: agentId).filter { !$0.isCallText }
    }

    public static func chatPending(_ outbox: [OutboxItem], agentId: String) -> [OutboxItem] {
        outbox.filter { $0.agentId == agentId && ($0.kind == .text || ($0.kind == .voice && $0.questionId == nil)) }
    }

    public func visibleOutbox(chat: [OutboxItem], calls: [OutboxItem]) -> [OutboxItem] {
        guard !calls.isEmpty else { return chat }
        var known = Set(chat.map(\.clientId))
        let pending = calls.filter { item in
            guard known.insert(item.clientId).inserted else { return false }
            return !messages(for: item.agentId).contains { $0.clientId == item.clientId }
        }
        return (chat + pending).sorted { $0.createdAt < $1.createdAt }
    }

    public func isInCall(agentId: String) -> Bool {
        activeCall(agentId: agentId)?.status == .active
    }

    public func wantsTyping(agentId: String, outbox: [OutboxItem], now: Date) -> Bool {
        guard let agent = agent(agentId), agent.activity != nil || agent.status == .refreshing else { return false }
        if isInCall(agentId: agentId) { return false }
        let pending = CrewState.chatPending(outbox, agentId: agentId)
        if pending.contains(where: { !$0.failed }) {
            return pending.contains { $0.ackedAt != nil && $0.kind == .text }
        }
        guard let last = messages(for: agentId).last(where: { !$0.isCallText && $0.kind != .notice && $0.role != .system }) else { return false }
        let fromAndrei = (last.role == .andrei && last.kind == .text) || (last.kind == .question && last.question?.isOpen == false)
        guard fromAndrei else { return false }
        let stamp: String = last.kind == .question ? (last.question?.answeredAt ?? last.createdAt) : last.createdAt
        guard let at = CrewDate.parse(stamp) else { return false }
        return now.timeIntervalSince(at) < CrewState.typingWindow
    }

    public func timeline(agentId: String, outbox: [OutboxItem], now: Date, calendar: Calendar) -> [TimelineItem] {
        CrewState.timeline(messages: messages(for: agentId), pending: CrewState.chatPending(outbox, agentId: agentId), typing: wantsTyping(agentId: agentId, outbox: outbox, now: now), now: now, calendar: calendar)
    }

    public static func timeline(messages: [Message], pending: [OutboxItem], typing: Bool, now: Date, calendar: Calendar) -> [TimelineItem] {
        var items: [TimelineItem] = []
        items.reserveCapacity(messages.count + pending.count + 8)
        var lastDay = ""
        for message in messages where !message.isCallText {
            let date = message.createdDate ?? Date(timeIntervalSince1970: 0)
            let key = ChatDay.key(date, calendar: calendar)
            if key != lastDay {
                lastDay = key
                items.append(.day(DayPill(key: key, label: ChatDay.label(date, now: now, calendar: calendar))))
            }
            items.append(.message(message))
        }
        for item in pending {
            items.append(.pending(item))
        }
        if typing {
            items.append(.typing)
        }
        return items
    }

    public func message(agentId: String, id: Int) -> Message? {
        messages(for: agentId).first { $0.id == id }
    }
}

extension OutboxItem {
    public func chatStatus(online: Bool) -> String {
        if failed {
            if let error, !error.isEmpty { return "not delivered: \(error)" }
            return "not delivered"
        }
        if ackedAt != nil { return kind == .voice ? "recognizing…" : "delivered" }
        if sentAt == nil && !online { return "waiting for connection…" }
        return "sending…"
    }
}
