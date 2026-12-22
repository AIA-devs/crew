import Foundation

public enum ClientID {
    public static func make() -> String {
        var generator = SystemRandomNumberGenerator()
        return (0..<12).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &generator)) }.joined()
    }
}

public struct OutboxItem: Hashable, Sendable, Identifiable {
    public enum Kind: String, Hashable, Sendable {
        case text
        case answer
        case voice
        case call
        case memory
        case todo
    }

    public enum Status: Hashable, Sendable {
        case queued
        case sent
        case delivered
        case notDelivered
    }

    public var clientId: String
    public var kind: Kind
    public var agentId: String
    public var text: String
    public var questionId: String?
    public var createdAt: Date
    public var sentAt: Date?
    public var ackedAt: Date?
    public var failed: Bool
    public var error: String?
    public var frame: ClientFrame
    public var binary: Data?
    public var replyTo: ReplyRef? = nil
    public var attachments: [Attachment] = []

    public var id: String { clientId }

    public var status: Status {
        if failed { return .notDelivered }
        if ackedAt != nil { return .delivered }
        if sentAt != nil { return .sent }
        return .queued
    }
}

public struct Outbox: Hashable, Sendable {
    public var ackTimeout: TimeInterval = 45
    public var ackedMessageTTL: TimeInterval = 180
    public var ackedAnswerTTL: TimeInterval = 15
    public var callStartTTL: TimeInterval = 12

    public static let todoClockSkew: TimeInterval = 120

    public private(set) var items: [OutboxItem] = []
    private var settledTodos: Set<String> = []

    public init() {}

    public func item(_ clientId: String) -> OutboxItem? {
        items.first { $0.clientId == clientId }
    }

    public func pending(for agentId: String) -> [OutboxItem] {
        items.filter { $0.agentId == agentId }
    }

    @discardableResult
    public mutating func add(kind: OutboxItem.Kind, agentId: String, text: String, questionId: String?, frame: ClientFrame, binary: Data? = nil, replyTo: ReplyRef? = nil, attachments: [Attachment] = [], clientId: String = ClientID.make(), now: Date) -> OutboxItem {
        let item = OutboxItem(
            clientId: clientId,
            kind: kind,
            agentId: agentId,
            text: text,
            questionId: questionId,
            createdAt: now,
            sentAt: nil,
            ackedAt: nil,
            failed: false,
            error: nil,
            frame: frame.with(clientId: clientId),
            binary: binary,
            replyTo: replyTo,
            attachments: attachments
        )
        items.append(item)
        return item
    }

    @discardableResult
    public mutating func addText(agentId: String, text: String, replyTo: ReplyRef? = nil, replyToId: Int? = nil, attachments: [Attachment] = [], clientId: String = ClientID.make(), now: Date) -> OutboxItem {
        let target: Int? = replyTo?.id ?? replyToId
        return add(kind: .text, agentId: agentId, text: text, questionId: nil, frame: .send(agentId: agentId, text: text, clientId: clientId, replyTo: target, attachments: attachments.map(\.id)), replyTo: replyTo, attachments: attachments, clientId: clientId, now: now)
    }

    @discardableResult
    public mutating func addAnswer(agentId: String, questionId: String, value: String, now: Date) -> OutboxItem {
        dropFailedAnswers(questionId: questionId)
        let clientId = ClientID.make()
        return add(kind: .answer, agentId: agentId, text: value, questionId: questionId, frame: .answer(agentId: agentId, questionId: questionId, value: value, clientId: clientId), clientId: clientId, now: now)
    }

    @discardableResult
    public mutating func addVoice(agentId: String, mime: String, data: Data, questionId: String?, replyTo: ReplyRef? = nil, replyToId: Int? = nil, attachments: [Attachment] = [], now: Date) -> OutboxItem {
        if let questionId { dropFailedAnswers(questionId: questionId) }
        let clientId = ClientID.make()
        let ref: ReplyRef? = questionId == nil ? replyTo : nil
        let target: Int? = questionId == nil ? (replyTo?.id ?? replyToId) : nil
        let files: [Attachment] = questionId == nil ? attachments : []
        return add(kind: .voice, agentId: agentId, text: "", questionId: questionId, frame: .voiceMessage(agentId: agentId, mime: mime, clientId: clientId, questionId: questionId, replyTo: target, attachments: files.map(\.id)), binary: data, replyTo: ref, attachments: files, clientId: clientId, now: now)
    }

    @discardableResult
    public mutating func addMemoryFix(agentId: String, itemId: String, action: MemoryFixAction, text: String?, now: Date) -> OutboxItem {
        items.removeAll { $0.kind == .memory && $0.failed && $0.agentId == agentId && $0.memoryFix?.itemId == itemId }
        let clientId = ClientID.make()
        let correction: String? = action == .correct ? text : nil
        return add(kind: .memory, agentId: agentId, text: correction ?? "", questionId: nil, frame: .memoryFix(agentId: agentId, itemId: itemId, action: action, text: correction, clientId: clientId), clientId: clientId, now: now)
    }

    @discardableResult
    public mutating func addTodo(title: String, now: Date) -> OutboxItem {
        let clientId = ClientID.make()
        return add(kind: .todo, agentId: "", text: title, questionId: nil, frame: .todoAdd(title: title, clientId: clientId), clientId: clientId, now: now)
    }

    public mutating func settleTodos(_ todos: [TodoItem]) {
        items.removeAll { (item: OutboxItem) -> Bool in
            guard item.kind == .todo else { return false }
            let earliest = item.createdAt.addingTimeInterval(-Outbox.todoClockSkew)
            let hit = todos.first { (todo: TodoItem) -> Bool in
                todo.title == item.text && !settledTodos.contains(todo.id) && (CrewDate.parse(todo.createdAt).map { $0 >= earliest } ?? false)
            }
            if let hit { settledTodos.insert(hit.id) }
            return hit != nil || item.ackedAt != nil
        }
    }

    public mutating func settleMemory(_ view: MemoryView) {
        items.removeAll { item in
            guard item.kind == .memory, item.agentId == view.agentId, item.ackedAt != nil, let fix = item.memoryFix else { return false }
            guard let line = view.item(fix.itemId) else { return true }
            return line.pending != nil
        }
    }

    public mutating func dropRejectedMemoryFixes(agentId: String) {
        items.removeAll { $0.kind == .memory && $0.agentId == agentId && $0.failed && $0.error != nil }
    }

    public mutating func prepareResend(now: Date) -> [OutboxItem] {
        items.removeAll { $0.kind == .call && now.timeIntervalSince($0.createdAt) > callStartTTL }
        return items.filter { $0.ackedAt == nil }
    }

    public mutating func markSent(_ clientIds: [String], now: Date) {
        let ids = Set(clientIds)
        for index in items.indices where ids.contains(items[index].clientId) && items[index].sentAt == nil {
            items[index].sentAt = now
        }
    }

    public mutating func ack(clientId: String, error: String?, answered: Bool, now: Date) {
        guard let index = items.firstIndex(where: { $0.clientId == clientId }) else { return }
        let item = items[index]
        if let error, item.kind != .call {
            items[index].failed = true
            items[index].error = error
            items[index].ackedAt = nil
            return
        }
        if item.kind == .call || answered {
            items.remove(at: index)
            return
        }
        items[index].ackedAt = now
        items[index].failed = false
    }

    public mutating func restartTimers(now: Date) {
        for index in items.indices where items[index].sentAt != nil && items[index].ackedAt == nil {
            items[index].sentAt = now
        }
    }

    public mutating func tick(now: Date, live: Bool = true) {
        items.removeAll { item in
            if item.kind == .call {
                return now.timeIntervalSince(item.createdAt) > callStartTTL + 3
            }
            guard let ackedAt = item.ackedAt else { return false }
            let ttl = (item.kind == .answer || item.kind == .memory || item.kind == .todo || item.questionId != nil) ? ackedAnswerTTL : ackedMessageTTL
            return now.timeIntervalSince(ackedAt) > ttl
        }
        guard live else { return }
        for index in items.indices {
            let item = items[index]
            guard item.kind != .call, item.ackedAt == nil, !item.failed, let sentAt = item.sentAt else { continue }
            if now.timeIntervalSince(sentAt) > ackTimeout {
                items[index].failed = true
            }
        }
    }

    public mutating func retry(clientId: String, now: Date) -> OutboxItem? {
        guard let index = items.firstIndex(where: { $0.clientId == clientId }) else { return nil }
        let item = items[index]
        if item.error == nil {
            items[index].failed = false
            items[index].sentAt = nil
            return items[index]
        }
        items.remove(at: index)
        let fresh = ClientID.make()
        return add(kind: item.kind, agentId: item.agentId, text: item.text, questionId: item.questionId, frame: item.frame, binary: item.binary, replyTo: item.replyTo, attachments: item.attachments, clientId: fresh, now: now)
    }

    public mutating func remove(clientId: String) {
        items.removeAll { $0.clientId == clientId }
    }

    public mutating func restore(_ pending: [PendingSend]) {
        for send in pending where item(send.clientId) == nil {
            if send.todo == true {
                add(kind: .todo, agentId: "", text: send.text, questionId: nil, frame: .todoAdd(title: send.text, clientId: send.clientId), clientId: send.clientId, now: send.createdAt)
                items[items.count - 1].sentAt = send.createdAt
                items[items.count - 1].failed = send.failed
                items[items.count - 1].error = send.error
                continue
            }
            add(kind: .text, agentId: send.agentId, text: send.text, questionId: nil, frame: .send(agentId: send.agentId, text: send.text, clientId: send.clientId, replyTo: send.replyToId, attachments: send.attachments.map(\.id)), replyTo: send.reply, attachments: send.attachments, clientId: send.clientId, now: send.createdAt)
            items[items.count - 1].failed = send.failed
            items[items.count - 1].error = send.error
        }
    }

    public mutating func dropPendingTexts() {
        items.removeAll { ($0.kind == .text || $0.kind == .todo) && $0.ackedAt == nil }
    }

    public mutating func dropFailedAnswers(questionId: String) {
        items.removeAll { $0.questionId == questionId && $0.failed }
    }

    public mutating func settle(with messages: [Message]) {
        var used = Set<Int>()
        var settled = Set<String>()
        for item in items where item.kind != .call && item.kind != .memory && item.kind != .todo {
            guard let hit = messages.first(where: { !used.contains($0.id) && (Outbox.settles(item, $0) || Outbox.questionSettles(item, $0)) }) else { continue }
            settled.insert(item.clientId)
            if hit.kind != .question { used.insert(hit.id) }
        }
        if !settled.isEmpty {
            items.removeAll { settled.contains($0.clientId) }
        }
    }

    static func settles(_ item: OutboxItem, _ message: Message) -> Bool {
        guard message.agentId == item.agentId else { return false }
        if let clientId = message.clientId { return clientId == item.clientId }
        if let questionId = item.questionId, message.kind == .question {
            return message.questionId == questionId && message.question?.isOpen == false
        }
        guard message.role == .andrei, message.kind == .text else { return false }
        if item.kind == .voice && item.questionId == nil { return message.via == "voice" }
        if item.kind == .text {
            let text = (item.attachments.isEmpty ? message.text : (message.text ?? ""))?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard message.via != "voice", text == item.text.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
            return item.attachments.isEmpty || message.attachments.map(\.id) == item.attachments.map(\.id)
        }
        return false
    }

    static func questionSettles(_ item: OutboxItem, _ message: Message) -> Bool {
        guard let questionId = item.questionId else { return false }
        return message.kind == .question && message.agentId == item.agentId && message.questionId == questionId && message.question?.isOpen == false
    }
}

public struct Liveness: Hashable, Sendable {
    public var silenceLimit: TimeInterval = 60
    public private(set) var lastReceived: Date?

    public init(silenceLimit: TimeInterval = 60) {
        self.silenceLimit = silenceLimit
    }

    public mutating func opened(now: Date) {
        lastReceived = now
    }

    public mutating func received(now: Date) {
        lastReceived = now
    }

    public mutating func closed() {
        lastReceived = nil
    }

    public func isDead(now: Date) -> Bool {
        isSilent(for: silenceLimit, now: now)
    }

    public func isSilent(for limit: TimeInterval, now: Date) -> Bool {
        guard let lastReceived else { return false }
        return now.timeIntervalSince(lastReceived) > limit
    }
}

public struct Backoff: Hashable, Sendable {
    public var base: TimeInterval = 0.5
    public var cap: TimeInterval = 10
    public private(set) var attempt: Int = 0

    public init(base: TimeInterval = 0.5, cap: TimeInterval = 10) {
        self.base = base
        self.cap = cap
    }

    public mutating func reset() {
        attempt = 0
    }

    public mutating func next(jitter: Double = Double.random(in: 0.8...1.2)) -> TimeInterval {
        let raw = min(cap / 1.2, base * pow(2, Double(min(attempt, 30))))
        attempt += 1
        return raw * jitter
    }
}
