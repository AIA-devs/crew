import Foundation

public struct TodoItem: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var done: Bool
    public var createdAt: String
    public var updatedAt: String
    public var doneAt: String?

    public init(id: String, title: String, done: Bool = false, createdAt: String = "", updatedAt: String = "", doneAt: String? = nil) {
        self.id = id
        self.title = title
        self.done = done
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.doneAt = doneAt
    }

    public var sequence: Int? {
        let digits = id.drop(while: { !$0.isASCII || !$0.isNumber })
        return digits.isEmpty ? nil : Int(digits)
    }

    enum CodingKeys: String, CodingKey {
        case id, title, done, createdAt, updatedAt, doneAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let id = try c.decode(String.self, forKey: .id)
        guard !id.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "a to-do without an id")
        }
        self.id = id
        title = c.lenient(String.self, .title) ?? ""
        done = c.lenient(Bool.self, .done) ?? false
        createdAt = c.lenient(String.self, .createdAt) ?? ""
        updatedAt = c.lenient(String.self, .updatedAt) ?? createdAt
        doneAt = c.lenient(String.self, .doneAt)
    }
}

public enum TodoText {
    public static let sectionTitle = "To-do"
    public static let placeholder = "New task"
    public static let failed = "Couldn’t update the task"
    public static let notAdded = "Not added"
    public static let limit = 200

    public static func clean(_ text: String) -> String {
        text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    public static func fits(_ text: String) -> Bool {
        let title = clean(text)
        return !title.isEmpty && title.utf16.count <= limit
    }

    public static func limited(_ text: String) -> String {
        guard text.utf16.count > limit else { return text }
        var kept = ""
        var used = 0
        for character in text {
            let size = String(character).utf16.count
            if used + size > limit { break }
            kept.append(character)
            used += size
        }
        return kept
    }

    public static func count(_ open: Int) -> String? {
        InboxText.words(open, "to do", "to do")
    }
}

public struct TodoChange: Hashable, Sendable {
    public var done: Bool?
    public var title: String?
    public var removed: Bool
    public var sentAt: Date

    public init(done: Bool? = nil, title: String? = nil, removed: Bool = false, sentAt: Date) {
        self.done = done
        self.title = title
        self.removed = removed
        self.sentAt = sentAt
    }

    func settled(by item: TodoItem?) -> TodoChange? {
        guard let item, !removed else { return item == nil ? nil : self }
        var left = self
        if left.done == item.done { left.done = nil }
        if left.title == item.title { left.title = nil }
        return left.done == nil && left.title == nil ? nil : left
    }
}

public struct TodoEdits: Hashable, Sendable {
    public static let confirmWindow: TimeInterval = PendingRemovals.confirmWindow

    public private(set) var changes: [String: TodoChange]

    public init() {
        self.changes = [:]
    }

    public var isEmpty: Bool { changes.isEmpty }

    public func isPending(_ id: String) -> Bool {
        changes[id] != nil
    }

    public var deadline: Date? {
        changes.values.map(\.sentAt).min().map { $0.addingTimeInterval(TodoEdits.confirmWindow) }
    }

    public mutating func setDone(_ id: String, _ done: Bool, at now: Date) {
        var change = changes[id] ?? TodoChange(sentAt: now)
        guard !change.removed else { return }
        change.done = done
        change.sentAt = now
        changes[id] = change
    }

    public mutating func setTitle(_ id: String, _ title: String, at now: Date) {
        var change = changes[id] ?? TodoChange(sentAt: now)
        guard !change.removed else { return }
        change.title = title
        change.sentAt = now
        changes[id] = change
    }

    @discardableResult
    public mutating func remove(_ id: String, at now: Date) -> Bool {
        guard changes[id]?.removed != true else { return false }
        changes[id] = TodoChange(removed: true, sentAt: now)
        return true
    }

    public mutating func restart(at now: Date) {
        changes = changes.mapValues { (change: TodoChange) -> TodoChange in
            var change = change
            change.sentAt = now
            return change
        }
    }

    public mutating func confirm(_ todos: [TodoItem]) {
        guard !changes.isEmpty else { return }
        var byId: [String: TodoItem] = [:]
        for item in todos { byId[item.id] = item }
        var left: [String: TodoChange] = [:]
        for (id, change) in changes {
            if let rest = change.settled(by: byId[id]) { left[id] = rest }
        }
        changes = left
    }

    @discardableResult
    public mutating func expire(now: Date, current todos: [TodoItem]) -> [String] {
        confirm(todos)
        let late: [String] = changes.filter { now.timeIntervalSince($0.value.sentAt) >= TodoEdits.confirmWindow }.map(\.key).sorted()
        for id in late {
            changes[id] = nil
        }
        return late
    }

    public func rows(_ todos: [TodoItem], outbox: [OutboxItem] = []) -> [TodoRow] {
        var open: [TodoRow] = []
        var done: [TodoRow] = []
        var reopened: [TodoRow] = []
        var finished: [(row: TodoRow, at: Date)] = []
        for item in todos {
            guard let change = changes[item.id] else {
                let row = TodoRow(item: item, pending: false)
                if item.done { done.append(row) } else { open.append(row) }
                continue
            }
            if change.removed { continue }
            var shown = item
            if let title = change.title { shown.title = title }
            if let flag = change.done, flag != item.done {
                shown.done = flag
                shown.doneAt = flag ? CrewDate.format(change.sentAt) : nil
                let row = TodoRow(item: shown, pending: true)
                if flag { finished.append((row, change.sentAt)) } else { reopened.append(row) }
                continue
            }
            let row = TodoRow(item: shown, pending: true)
            if shown.done { done.append(row) } else { open.append(row) }
        }
        for row in reopened {
            let at = row.item.sequence.flatMap { sequence in open.firstIndex { ($0.item.sequence ?? Int.max) > sequence } } ?? open.count
            open.insert(row, at: at)
        }
        let latest = finished.enumerated().sorted { a, b in
            a.element.at == b.element.at ? a.offset < b.offset : a.element.at > b.element.at
        }.map(\.element.row)
        return open + outbox.filter { $0.kind == .todo }.map(TodoRow.init(waiting:)) + latest + done
    }
}

public struct TodoRow: Hashable, Sendable, Identifiable {
    public var item: TodoItem
    public var pending: Bool
    public var waiting: OutboxItem?

    public init(item: TodoItem, pending: Bool = false) {
        self.item = item
        self.pending = pending
    }

    public init(waiting: OutboxItem) {
        self.init(item: TodoItem(id: "new-\(waiting.clientId)", title: waiting.text), pending: true)
        self.waiting = waiting
    }

    public func tick(live: Bool) -> TickState? {
        if let waiting { return waiting.tick }
        return pending && !live ? .pending : nil
    }

    public var id: String { item.id }
    public var title: String { item.title }
    public var done: Bool { item.done }
}

public struct TodoSection: Hashable, Sendable {
    public var rows: [TodoRow]

    public init(rows: [TodoRow] = []) {
        self.rows = rows
    }

    public var title: String { TodoText.sectionTitle }
    public var openCount: Int { rows.filter { !$0.done }.count }
    public var detail: String { "\(openCount)" }
}
