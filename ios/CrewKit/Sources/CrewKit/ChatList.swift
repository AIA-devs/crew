import Foundation

public struct ChatListItem: Hashable, Sendable, Identifiable {
    public var row: AgentRow
    public var projectName: String
    public var unread: Int
    public var typing: Bool

    public init(row: AgentRow, projectName: String, unread: Int, typing: Bool) {
        self.row = row
        self.projectName = projectName
        self.unread = unread
        self.typing = typing
    }

    public var id: String { row.id }
    public var canMarkRead: Bool { unread > 0 }
}

public struct ChatListPage: Hashable, Sendable {
    public var rows: [ChatListItem]
    public var summary: String
    public var query: String

    public init(rows: [ChatListItem], summary: String, query: String) {
        self.rows = rows
        self.summary = summary
        self.query = query
    }

    public var searching: Bool { !query.isEmpty }
    public var noResults: Bool { searching && rows.isEmpty }
}

public enum ChatListText {
    public static func summary(_ agents: [AgentView]) -> String {
        var parts: [String] = []
        let questions = agents.reduce(0) { $0 + $1.openQuestions }
        let needing = agents.filter { $0.attention > 0 }.count
        if questions > 0 {
            parts.append(questions == 1 ? "1 question waits for you" : "\(questions) questions wait for you")
        } else if needing > 0 {
            parts.append(needing == 1 ? "1 agent needs you" : "\(needing) agents need you")
        }
        let working = agents.filter { $0.status == .working }.count
        if working > 0 {
            parts.append(working == 1 ? "1 agent at work" : "\(working) agents at work")
        }
        if parts.isEmpty {
            return agents.isEmpty ? "" : "All quiet"
        }
        return parts.joined(separator: " · ")
    }

    public static func query(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func matches(_ item: ChatListItem, query: String) -> Bool {
        let needle = ChatListText.query(query)
        if needle.isEmpty { return true }
        let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
        return [item.row.name, item.projectName, item.row.preview].contains { $0.range(of: needle, options: options) != nil }
    }

    public static func badge(_ row: AgentRow) -> String {
        guard row.counter > 0 else { return "" }
        if row.counterIsAttention { return row.counter == 1 ? "1 needs you" : "\(row.counter) need you" }
        return row.counter == 1 ? "1 unread" : "\(row.counter) unread"
    }

    public static func accessibility(_ item: ChatListItem, time: String) -> String {
        let row = item.row
        let preview = row.preview.isEmpty ? "No messages yet" : row.preview
        let parts: [String] = [
            row.name,
            row.pinned ? "pinned" : "",
            row.status.text,
            badge(row),
            preview,
            time,
        ]
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }

    public static func sleep(_ sleep: SleepState?, agentName: String?, calendar: Calendar) -> String? {
        guard let sleep else { return nil }
        let time = ChatDay.clock(sleep.sinceDate, calendar: calendar)
        let since = time.isEmpty ? "" : " at \(time)"
        if let agentName, !sleep.byAndrei, !agentName.isEmpty {
            return "Turned on by \(agentName)\(since)"
        }
        return "Turned on\(since)"
    }
}

extension CrewState {
    public func chatList(query: String = "") -> ChatListPage {
        let needle = ChatListText.query(query)
        let items: [ChatListItem] = agentRows().compactMap { row in
            guard let agent = agent(row.id) else { return nil }
            return ChatListItem(row: row, projectName: agent.projectName, unread: agent.unread, typing: row.status.isActivity)
        }
        let rows = needle.isEmpty ? items : items.filter { ChatListText.matches($0, query: needle) }
        return ChatListPage(rows: rows, summary: ChatListText.summary(agents), query: needle)
    }
}
