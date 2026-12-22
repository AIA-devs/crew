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

public typealias AgendaRemovals = PendingRemovals
public typealias ScheduleRemovals = PendingRemovals

public struct PendingRemovals: Hashable, Sendable {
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
        sentAt.values.min().map { $0.addingTimeInterval(PendingRemovals.confirmWindow) }
    }

    @discardableResult
    public mutating func begin(_ itemId: String, at now: Date) -> Bool {
        guard sentAt[itemId] == nil else { return false }
        sentAt[itemId] = now
        return true
    }

    public mutating func restart(at now: Date) {
        sentAt = sentAt.mapValues { _ in now }
    }

    public mutating func confirm(_ agenda: [AgendaItem]) {
        confirm(open: agenda.map(\.id))
    }

    public mutating func confirm(_ schedules: [ScheduleItem]) {
        confirm(open: schedules.map(\.id))
    }

    public mutating func confirm(open ids: [String]) {
        guard !sentAt.isEmpty else { return }
        let open: Set<String> = Set(ids)
        sentAt = sentAt.filter { open.contains($0.key) }
    }

    @discardableResult
    public mutating func expire(now: Date) -> [String] {
        let late: [String] = sentAt.filter { now.timeIntervalSince($0.value) >= PendingRemovals.confirmWindow }.map(\.key).sorted()
        for id in late {
            sentAt[id] = nil
        }
        return late
    }
}

public struct ScheduleLine: Hashable, Sendable {
    public var text: String
    public var failing: Bool

    public init(text: String, failing: Bool = false) {
        self.text = text
        self.failing = failing
    }

    public var spoken: String {
        guard failing else { return text }
        return text.isEmpty ? ScheduleText.failing : text + " · " + ScheduleText.failing
    }
}

public enum ScheduleText {
    public static let weekdays: [String] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    public static let failing: String = "check failing"
    public static let sectionTitle: String = "Reminders"
    public static let removeFailed: String = "Couldn’t remove it. Try again."

    public static func kindLabel(_ icon: ScheduleIcon) -> String {
        switch icon {
        case .once: return "Reminder"
        case .repeating: return "Repeating reminder"
        case .watch: return "Watcher"
        }
    }

    public static func line(_ item: ScheduleItem, now: Date, calendar: Calendar) -> ScheduleLine {
        if item.isWatch {
            var parts: [String] = ["Watching"]
            let interval: String = every(item.every)
            if !interval.isEmpty { parts.append(interval) }
            let end: String = until(item.untilDate, now: now, calendar: calendar)
            if !end.isEmpty { parts.append("until \(end)") }
            return ScheduleLine(text: parts.joined(separator: " · "), failing: item.failing)
        }
        var parts: [String] = []
        let next: String = when(item.nextDate, now: now, calendar: calendar)
        if !next.isEmpty { parts.append(next) }
        if item.repeats, let rule = item.repeatRule?.trimmingCharacters(in: .whitespacesAndNewlines) {
            parts.append(rule)
        }
        return ScheduleLine(text: parts.joined(separator: " · "))
    }

    public static func when(_ date: Date?, now: Date, calendar: Calendar) -> String {
        guard let date else { return "" }
        let clock: String = ChatDay.clock(date, calendar: calendar)
        let ahead: Int = ChatDay.daysBetween(now, and: date, calendar: calendar)
        if ahead == 0 { return "Today \(clock)" }
        if ahead == 1 { return "Tomorrow \(clock)" }
        if ahead == -1 { return "Yesterday \(clock)" }
        if ahead > 1 && ahead <= 6 {
            let weekday: Int = calendar.component(.weekday, from: date)
            return "\(weekdays[max(0, min(6, weekday - 1))]) \(clock)"
        }
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        let month: String = String(ChatDay.months[max(0, min(11, (parts.month ?? 1) - 1))].prefix(3))
        let day: Int = parts.day ?? 1
        let year: Int = calendar.component(.year, from: now)
        if let other = parts.year, other != year { return "\(month) \(day), \(other), \(clock)" }
        return "\(month) \(day), \(clock)"
    }

    public static func until(_ date: Date?, now: Date, calendar: Calendar) -> String {
        let text: String = when(date, now: now, calendar: calendar)
        if text.hasPrefix("Today ") { return String(text.dropFirst("Today ".count)) }
        if text.hasPrefix("Tomorrow ") || text.hasPrefix("Yesterday ") {
            return text.prefix(1).lowercased() + text.dropFirst()
        }
        return text
    }

    public static func every(_ milliseconds: Int?) -> String {
        guard let milliseconds, milliseconds > 0 else { return "" }
        if milliseconds < 60_000 {
            return "every \(max(1, Int((Double(milliseconds) / 1000).rounded()))) s"
        }
        let minutes: Int = Int((Double(milliseconds) / 60_000).rounded())
        if minutes % 1440 == 0 { return "every \(minutes / 1440) d" }
        if minutes % 60 == 0 { return "every \(minutes / 60) h" }
        return "every \(minutes) min"
    }
}
