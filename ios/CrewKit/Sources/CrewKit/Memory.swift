import Foundation

public struct MemoryFixAction: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let forget = MemoryFixAction(rawValue: "forget")
    public static let correct = MemoryFixAction(rawValue: "correct")
}

public struct MemorySectionKey: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let rules = MemorySectionKey(rawValue: "rules")
    public static let tasks = MemorySectionKey(rawValue: "tasks")
    public static let now = MemorySectionKey(rawValue: "now")
    public static let other = MemorySectionKey(rawValue: "other")
    public static let decisions = MemorySectionKey(rawValue: "decisions")
}

public struct MemoryPending: Codable, Hashable, Sendable {
    public var action: MemoryFixAction
    public var text: String?
    public var at: String

    public init(action: MemoryFixAction, text: String? = nil, at: String) {
        self.action = action
        self.text = text
        self.at = at
    }

    enum CodingKeys: String, CodingKey {
        case action, text, at
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        action = try c.decode(MemoryFixAction.self, forKey: .action)
        text = c.lenient(String.self, .text)
        at = c.lenient(String.self, .at) ?? ""
    }
}

public struct MemoryItem: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var task: String?
    public var title: String?
    public var state: String?
    public var date: String?
    public var pending: MemoryPending?

    public init(id: String, text: String, task: String? = nil, title: String? = nil, state: String? = nil, date: String? = nil, pending: MemoryPending? = nil) {
        self.id = id
        self.text = text
        self.task = task
        self.title = title
        self.state = state
        self.date = date
        self.pending = pending
    }

    enum CodingKeys: String, CodingKey {
        case id, text, task, title, state, date, pending
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = c.lenient(String.self, .text) ?? ""
        task = c.lenient(String.self, .task)
        title = c.lenient(String.self, .title)
        state = c.lenient(String.self, .state)
        date = c.lenient(String.self, .date)
        pending = c.lenient(MemoryPending.self, .pending)
    }
}

public struct MemorySection: Codable, Hashable, Sendable {
    public var key: MemorySectionKey
    public var title: String
    public var file: String
    public var items: [MemoryItem]

    public init(key: MemorySectionKey, title: String, file: String = "index.md", items: [MemoryItem] = []) {
        self.key = key
        self.title = title
        self.file = file
        self.items = items
    }

    enum CodingKeys: String, CodingKey {
        case key, title, file, items
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = c.lenient(MemorySectionKey.self, .key) ?? .other
        title = c.lenient(String.self, .title) ?? ""
        file = c.lenient(String.self, .file) ?? ""
        items = (c.lenient([Lossy<MemoryItem>].self, .items) ?? []).compactMap(\.value)
    }
}

public struct MemoryView: Codable, Hashable, Sendable {
    public var agentId: String
    public var sections: [MemorySection]
    public var updatedAt: String?

    public init(agentId: String, sections: [MemorySection] = [], updatedAt: String? = nil) {
        self.agentId = agentId
        self.sections = sections
        self.updatedAt = updatedAt
    }

    public var updatedDate: Date? { updatedAt.flatMap(CrewDate.parse) }

    public func item(_ itemId: String) -> MemoryItem? {
        for section in sections {
            if let item = section.items.first(where: { $0.id == itemId }) { return item }
        }
        return nil
    }

    enum CodingKeys: String, CodingKey {
        case agentId, sections, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agentId = c.lenient(String.self, .agentId) ?? ""
        sections = (c.lenient([Lossy<MemorySection>].self, .sections) ?? []).compactMap(\.value)
        updatedAt = c.lenient(String.self, .updatedAt)
    }
}

public struct MemoryFix: Hashable, Sendable {
    public var agentId: String
    public var itemId: String
    public var action: MemoryFixAction
    public var text: String?

    public init(agentId: String, itemId: String, action: MemoryFixAction, text: String? = nil) {
        self.agentId = agentId
        self.itemId = itemId
        self.action = action
        self.text = text
    }
}

extension OutboxItem {
    public var memoryFix: MemoryFix? {
        guard case .memoryFix(let agentId, let itemId, let action, let text, _) = frame else { return nil }
        return MemoryFix(agentId: agentId, itemId: itemId, action: action, text: text)
    }
}

public enum MemoryCorrection: Hashable, Sendable {
    public static let limit = 1000
    public static let problem = "Write the corrected line, up to 1000 characters."

    case ok(String)
    case empty
    case same
    case tooLong

    public static func check(original: String, text: String) -> MemoryCorrection {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .empty }
        if trimmed.count > limit { return .tooLong }
        if trimmed == original.trimmingCharacters(in: .whitespacesAndNewlines) { return .same }
        return .ok(trimmed)
    }

    public var text: String? {
        if case .ok(let text) = self { return text }
        return nil
    }

    public var canSave: Bool { text != nil }

    public var message: String? {
        switch self {
        case .tooLong: return MemoryCorrection.problem
        default: return nil
        }
    }
}

public enum MemoryRowStatus: Hashable, Sendable {
    case normal
    case pending(String)
    case notDelivered(String, clientId: String)
    case refused(String, clientId: String)

    public var canChange: Bool {
        switch self {
        case .normal, .refused: return true
        case .pending, .notDelivered: return false
        }
    }

    public var faded: Bool { !canChange }
}

public struct MemoryRow: Hashable, Sendable, Identifiable {
    public var item: MemoryItem
    public var section: MemorySectionKey
    public var sectionTitle: String
    public var primary: String
    public var secondary: String?
    public var date: String?
    public var emphasized: Bool
    public var status: MemoryRowStatus

    public init(item: MemoryItem, section: MemorySectionKey, sectionTitle: String, status: MemoryRowStatus = .normal) {
        self.item = item
        self.section = section
        self.sectionTitle = sectionTitle
        self.status = status
        if section == .tasks, let title = item.title, !title.isEmpty {
            self.primary = title
            let state = (item.state ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            self.secondary = state.isEmpty ? nil : state
            self.emphasized = true
        } else {
            self.primary = item.text
            self.secondary = nil
            self.emphasized = false
        }
        let date = (item.date ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        self.date = date.isEmpty ? nil : date
    }

    public var id: String { item.id }
    public var canChange: Bool { status.canChange }
}

public struct MemoryPageSection: Hashable, Sendable, Identifiable {
    public var index: Int
    public var key: MemorySectionKey
    public var title: String
    public var rows: [MemoryRow]

    public init(index: Int, key: MemorySectionKey, title: String, rows: [MemoryRow]) {
        self.index = index
        self.key = key
        self.title = title
        self.rows = rows
    }

    public var id: String { "\(index)-\(key.rawValue)-\(title)" }
    public var detail: String { "\(rows.count)" }
    public var isEmpty: Bool { rows.isEmpty }
}

public enum MemoryPageState: Hashable, Sendable {
    case loading
    case missing
    case loaded
}

public struct MemoryPage: Hashable, Sendable {
    public var agentId: String
    public var state: MemoryPageState
    public var sections: [MemoryPageSection]
    public var updated: String?

    public init(agentId: String, state: MemoryPageState, sections: [MemoryPageSection] = [], updated: String? = nil) {
        self.agentId = agentId
        self.state = state
        self.sections = sections
        self.updated = updated
    }
}

public enum MemoryText {
    public static let title = "What I remember"
    public static let empty = "Nothing here"
    public static let missing = "No memory for this agent"
    public static let quoteLimit = 80
    public static let sending = "sending…"
    public static let waiting = "waiting for connection…"
    public static let noFiles = "No memory files yet"

    public static func asked(_ iso: String, now: Date, calendar: Calendar) -> String {
        let short = ChatDay.relativeShort(iso, now: now, calendar: calendar)
        if short.isEmpty || short == "now" { return "asked just now" }
        if short.hasSuffix(" min") || short.hasSuffix(" h") { return "asked \(short) ago" }
        return "asked on \(short)"
    }

    public static func pending(action: MemoryFixAction, text: String?, when: String) -> String {
        if action == .correct {
            return "Correcting to «\(quote(text ?? ""))» · \(when)"
        }
        return "Forgetting… · \(when)"
    }

    public static func pending(action: MemoryFixAction, text: String?, at: String, now: Date, calendar: Calendar) -> String {
        pending(action: action, text: text, when: asked(at, now: now, calendar: calendar))
    }

    public static func quote(_ text: String) -> String {
        let flat = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
        guard flat.count > quoteLimit else { return flat }
        return String(flat.prefix(quoteLimit - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }

    public static func updated(_ iso: String?, now: Date, calendar: Calendar) -> String? {
        guard let iso else { return noFiles }
        guard let date = CrewDate.parse(iso) else { return nil }
        let day = ChatDay.label(date, now: now, calendar: calendar)
        let when = day == "Today" || day == "Yesterday" ? day.lowercased() : day
        return "Updated \(when) at \(ChatDay.clock(date, calendar: calendar))"
    }

    public static let notDelivered = "Not delivered"
}

extension Outbox {
    public func memoryFixes(agentId: String) -> [OutboxItem] {
        items.filter { $0.kind == .memory && $0.agentId == agentId }
    }
}

extension CrewState {
    public func memoryStatus(_ item: MemoryItem, agentId: String, outbox: [OutboxItem], now: Date, calendar: Calendar) -> MemoryRowStatus {
        if let pending = item.pending {
            return .pending(MemoryText.pending(action: pending.action, text: pending.text, at: pending.at, now: now, calendar: calendar))
        }
        let mine = outbox.last { $0.kind == .memory && $0.agentId == agentId && $0.memoryFix?.itemId == item.id }
        guard let mine, let fix = mine.memoryFix else { return .normal }
        if mine.failed, let error = mine.error {
            return .refused(error, clientId: mine.clientId)
        }
        let asked = MemoryText.asked(CrewDate.format(mine.createdAt), now: now, calendar: calendar)
        if mine.failed {
            return .notDelivered(MemoryText.pending(action: fix.action, text: fix.text, when: asked), clientId: mine.clientId)
        }
        let when: String
        if mine.ackedAt != nil {
            when = asked
        } else if mine.sentAt == nil && connection != .open {
            when = MemoryText.waiting
        } else {
            when = MemoryText.sending
        }
        return .pending(MemoryText.pending(action: fix.action, text: fix.text, when: when))
    }

    public func memoryPage(agentId: String, outbox: [OutboxItem], now: Date, calendar: Calendar) -> MemoryPage {
        guard let view = memory[agentId] else {
            return MemoryPage(agentId: agentId, state: memoryMissing.contains(agentId) ? .missing : .loading)
        }
        let sections = view.sections.enumerated().map { index, section in
            MemoryPageSection(index: index, key: section.key, title: section.title, rows: section.items.map { item in
                MemoryRow(item: item, section: section.key, sectionTitle: section.title, status: memoryStatus(item, agentId: agentId, outbox: outbox, now: now, calendar: calendar))
            })
        }
        return MemoryPage(agentId: agentId, state: .loaded, sections: sections, updated: MemoryText.updated(view.updatedAt, now: now, calendar: calendar))
    }
}
