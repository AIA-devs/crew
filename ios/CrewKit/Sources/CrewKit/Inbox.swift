import Foundation

public struct InboxKind: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let question = InboxKind(rawValue: "question")
    public static let secret = InboxKind(rawValue: "secret")
    public static let prompt = InboxKind(rawValue: "prompt")
    public static let missedCall = InboxKind(rawValue: "missed-call")
    public static let pr = InboxKind(rawValue: "pr")
    public static let agenda = InboxKind(rawValue: "agenda")

    public static let known: [InboxKind] = [.question, .secret, .prompt, .missedCall, .pr, .agenda]
    public static let attention: [InboxKind] = [.question, .secret, .prompt, .missedCall]
}

public enum PullRequestChipTone: String, Hashable, Sendable {
    case green
    case red
    case amber
    case grey
}

public struct PullRequestChip: Hashable, Sendable, Identifiable {
    public var text: String
    public var tone: PullRequestChipTone

    public init(text: String, tone: PullRequestChipTone) {
        self.text = text
        self.tone = tone
    }

    public var id: String { text }
}

public struct InboxPullRequest: Codable, Hashable, Sendable {
    public var repo: String
    public var number: Int
    public var title: String
    public var url: String
    public var createdAt: String
    public var updatedAt: String
    public var review: String?
    public var checks: String?
    public var conflicts: Bool
    public var author: String?

    public init(repo: String, number: Int, title: String, url: String = "", createdAt: String = "", updatedAt: String = "", review: String? = nil, checks: String? = nil, conflicts: Bool = false, author: String? = nil) {
        self.repo = repo
        self.number = number
        self.title = title
        self.url = url
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.review = review
        self.checks = checks
        self.conflicts = conflicts
        self.author = author
    }

    public var line: String {
        let ref: String = number > 0 ? "\(repo) #\(number)" : repo
        guard let author, !author.isEmpty else { return ref }
        return "\(ref) · by \(author)"
    }

    public var link: URL? { AgentPanelModel.safeURL(url) }

    public var chips: [PullRequestChip] {
        var chips: [PullRequestChip] = []
        switch review {
        case "approved": chips.append(PullRequestChip(text: "Approved", tone: .green))
        case "changes_requested": chips.append(PullRequestChip(text: "Changes requested", tone: .red))
        case "review_required": chips.append(PullRequestChip(text: "Review required", tone: .grey))
        default: break
        }
        switch checks {
        case "passing": chips.append(PullRequestChip(text: "Checks passing", tone: .green))
        case "failing": chips.append(PullRequestChip(text: "Checks failing", tone: .red))
        case "running": chips.append(PullRequestChip(text: "Checks running", tone: .amber))
        default: break
        }
        if conflicts { chips.append(PullRequestChip(text: "Conflicts", tone: .red)) }
        return chips
    }

    enum CodingKeys: String, CodingKey {
        case repo, number, title, url, createdAt, updatedAt, review, checks, conflicts, author
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        repo = c.lenient(String.self, .repo) ?? ""
        number = c.lenient(Int.self, .number) ?? 0
        title = c.lenient(String.self, .title) ?? ""
        url = c.lenient(String.self, .url) ?? ""
        createdAt = c.lenient(String.self, .createdAt) ?? ""
        updatedAt = c.lenient(String.self, .updatedAt) ?? createdAt
        review = c.lenient(String.self, .review)
        checks = c.lenient(String.self, .checks)
        conflicts = c.lenient(Bool.self, .conflicts) ?? false
        author = c.lenient(String.self, .author)
    }
}

public struct InboxPrompt: Codable, Hashable, Sendable {
    public var text: String
    public var kind: String
    public var link: String

    public init(text: String, kind: String = "", link: String = "") {
        self.text = text
        self.kind = kind
        self.link = link
    }

    enum CodingKeys: String, CodingKey {
        case text, kind, link
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = c.lenient(String.self, .text) ?? ""
        kind = c.lenient(String.self, .kind) ?? ""
        link = c.lenient(String.self, .link) ?? ""
    }
}

public struct InboxItem: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var agentId: String?
    public var kind: InboxKind
    public var urgent: Bool
    public var at: String
    public var message: Message?
    public var agenda: AgendaItem?
    public var prompt: InboxPrompt?
    public var pr: InboxPullRequest?

    public init(id: String, agentId: String?, kind: InboxKind, urgent: Bool = false, at: String = "", message: Message? = nil, agenda: AgendaItem? = nil, prompt: InboxPrompt? = nil, pr: InboxPullRequest? = nil) {
        self.id = id
        self.agentId = agentId
        self.kind = kind
        self.urgent = urgent
        self.at = at
        self.message = message
        self.agenda = agenda
        self.prompt = prompt
        self.pr = pr
    }

    public var date: Date? { CrewDate.parse(at) }

    public var isShowable: Bool {
        switch kind {
        case .question: return message?.question != nil
        case .secret: return message?.secret != nil
        case .prompt: return !(prompt?.text ?? "").isEmpty
        case .missedCall: return true
        case .pr: return pr.map { !$0.repo.isEmpty || !$0.title.isEmpty } ?? false
        case .agenda: return agenda != nil
        default: return false
        }
    }

    enum CodingKeys: String, CodingKey {
        case id, agentId, kind, urgent, at, message, agenda, prompt, pr
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.lenient(InboxKind.self, .kind) ?? InboxKind(rawValue: "")
        message = c.lenient(Message.self, .message)
        agenda = c.lenient(AgendaItem.self, .agenda)
        prompt = c.lenient(InboxPrompt.self, .prompt)
        pr = c.lenient(InboxPullRequest.self, .pr)
        let owner = c.lenient(String.self, .agentId) ?? message?.agentId ?? ""
        if owner.isEmpty {
            guard kind == .pr else {
                throw DecodingError.dataCorruptedError(forKey: .agentId, in: c, debugDescription: "an inbox item without an agent")
            }
            agentId = nil
        } else {
            agentId = owner
        }
        urgent = c.lenient(Bool.self, .urgent) ?? false
        at = c.lenient(String.self, .at) ?? message?.createdAt ?? agenda?.createdAt ?? pr?.createdAt ?? ""
    }
}

public enum InboxTone: String, Hashable, Sendable {
    case attention
    case muted
}

public enum InboxSectionKind: String, Hashable, Sendable, CaseIterable {
    case needsAnswer
    case missedCalls
    case pullRequests
    case toDiscuss

    public var title: String {
        switch self {
        case .needsAnswer: return "Needs an answer"
        case .missedCalls: return "Missed calls"
        case .pullRequests: return "Pull requests"
        case .toDiscuss: return "To discuss"
        }
    }

    public static func of(_ kind: InboxKind) -> InboxSectionKind? {
        switch kind {
        case .question, .secret, .prompt: return .needsAnswer
        case .missedCall: return .missedCalls
        case .pr: return .pullRequests
        case .agenda: return .toDiscuss
        default: return nil
        }
    }
}

public struct InboxEntry: Hashable, Sendable, Identifiable {
    public var item: InboxItem
    public var agentName: String
    public var age: String
    public var message: Message?
    public var callLine: String

    public init(item: InboxItem, agentName: String, age: String, message: Message?, callLine: String = "") {
        self.item = item
        self.agentName = agentName
        self.age = age
        self.message = message
        self.callLine = callLine
    }

    public var id: String { item.id }
    public var agentId: String { item.agentId ?? "" }
    public var hasAgent: Bool { !(item.agentId ?? "").isEmpty }
    public var kind: InboxKind { item.kind }
    public var pr: InboxPullRequest? { item.pr }
    public var question: QuestionCard? { message?.question }
    public var secret: SecretCard? { message?.secret }
    public var agenda: AgendaItem? { item.agenda }
    public var promptText: String { item.prompt?.text ?? "" }
    public var promptLink: URL? { AgentPanelModel.safeURL(item.prompt?.link) }
}

public struct InboxSection: Hashable, Sendable, Identifiable {
    public var kind: InboxSectionKind
    public var entries: [InboxEntry]

    public init(kind: InboxSectionKind, entries: [InboxEntry]) {
        self.kind = kind
        self.entries = entries
    }

    public var id: String { kind.rawValue }
    public var title: String { kind.title }
    public var detail: String { "\(entries.count)" }
}

public struct InboxPage: Hashable, Sendable {
    public var sections: [InboxSection]
    public var summary: String
    public var count: Int
    public var tone: InboxTone
    public var todo: TodoSection

    public init(sections: [InboxSection], summary: String, count: Int, tone: InboxTone, todo: TodoSection = TodoSection()) {
        self.sections = sections
        self.summary = summary
        self.count = count
        self.tone = tone
        self.todo = todo
    }

    public var isEmpty: Bool { count == 0 }

    public var agendaIds: [String] {
        sections.flatMap(\.entries).compactMap { $0.agenda?.id }
    }
}

public enum InboxText {
    public static let title = "Tasks"
    public static let empty = "Nothing waits for you"

    public static func summary(_ items: [InboxItem], todos: Int = 0) -> String {
        let shown = items.filter(\.isShowable)
        func count(_ kind: InboxKind) -> Int { shown.filter { $0.kind == kind }.count }
        let parts: [String] = [
            words(count(.question), "question", "questions"),
            words(count(.secret), "secret", "secrets"),
            words(count(.prompt), "prompt in T3", "prompts in T3"),
            words(count(.missedCall), "missed call", "missed calls"),
            words(count(.pr), "pull request", "pull requests"),
            words(count(.agenda), "to discuss", "to discuss"),
            TodoText.count(todos),
        ].compactMap { $0 }
        guard !parts.isEmpty else { return empty }
        return parts.joined(separator: " · ")
    }

    public static func tone(_ items: [InboxItem]) -> InboxTone {
        items.contains { $0.isShowable && InboxKind.attention.contains($0.kind) } ? .attention : .muted
    }

    public static func age(_ iso: String, now: Date, calendar: Calendar) -> String {
        AgentPageText.age(iso, now: now, calendar: calendar)
    }

    static func words(_ count: Int, _ one: String, _ many: String) -> String? {
        guard count > 0 else { return nil }
        return "\(count) \(count == 1 ? one : many)"
    }
}

extension CrewState {
    public func inboxMessage(_ item: InboxItem) -> Message? {
        guard let message = item.message else { return nil }
        return messages(for: message.agentId).last { $0.id == message.id } ?? message
    }

    public func inboxPage(now: Date, calendar: Calendar, todoEdits: TodoEdits = TodoEdits(), outbox: [OutboxItem] = []) -> InboxPage {
        let shown = inbox.filter(\.isShowable)
        var grouped: [InboxSectionKind: [InboxEntry]] = [:]
        for item in shown {
            guard let section = InboxSectionKind.of(item.kind) else { continue }
            let name: String
            if let agentId = item.agentId, !agentId.isEmpty {
                name = agent(agentId)?.name ?? agentId
            } else {
                name = item.pr?.repo ?? ""
            }
            let message = inboxMessage(item)
            var callLine = ""
            if item.kind == .missedCall, let message, let row = callRow(for: message, agentName: name, now: now, calendar: calendar) {
                callLine = row.subtitle
            }
            let entry = InboxEntry(item: item, agentName: name, age: InboxText.age(item.at, now: now, calendar: calendar), message: message, callLine: callLine)
            grouped[section, default: []].append(entry)
        }
        let sections = InboxSectionKind.allCases.compactMap { kind -> InboxSection? in
            guard let entries = grouped[kind], !entries.isEmpty else { return nil }
            return InboxSection(kind: kind, entries: entries)
        }
        let todo = TodoSection(rows: todoEdits.rows(todos, outbox: outbox))
        let open = todo.openCount
        return InboxPage(sections: sections, summary: InboxText.summary(shown, todos: open), count: shown.count + open, tone: InboxText.tone(shown), todo: todo)
    }
}
