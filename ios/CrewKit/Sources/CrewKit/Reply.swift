import Foundation

public struct ReplyRef: Codable, Hashable, Sendable {
    public static let quoteLimit = 280

    public var id: Int
    public var role: MessageRole
    public var text: String
    public var via: String?

    public init(id: Int, role: MessageRole, text: String, via: String? = nil) {
        self.id = id
        self.role = role
        self.text = text
        self.via = via
    }

    public var isVoice: Bool { via == "voice" }
    public var isFromAgent: Bool { role == .agent }

    public static func of(_ message: Message) -> ReplyRef? {
        guard message.kind == .text, message.role == .andrei || message.role == .agent else { return nil }
        var text = PlainText.truncate(PlainText.from(markdown: message.text ?? ""), to: quoteLimit)
        if text.isEmpty { text = AttachmentText.quote(message.attachments) }
        guard !text.isEmpty else { return nil }
        return ReplyRef(id: message.id, role: message.role, text: text, via: message.via == "voice" ? "voice" : nil)
    }

    public init?(json: JSONValue?) {
        guard let json, let id = json["id"]?.intValue, id > 0 else { return nil }
        self.id = id
        self.role = MessageRole(rawValue: json["role"]?.stringValue ?? "agent")
        self.text = json["text"]?.stringValue ?? ""
        self.via = json["via"]?.stringValue
    }

    public func author(agentName: String) -> String {
        isFromAgent ? agentName : "You"
    }

    public func composerTitle(agentName: String) -> String {
        isFromAgent ? "Reply to \(agentName)" : "Reply to yourself"
    }
}

extension Message {
    public var replyTo: ReplyRef? { kind == .text ? ReplyRef(json: body["replyTo"]) : nil }
    public var canBeReplyTarget: Bool { ReplyRef.of(self) != nil }
}

extension PlainText {
    public static func truncate(_ text: String, to limit: Int) -> String {
        guard limit > 0, text.count > limit else { return text }
        var head = String(text.prefix(limit - 1))
        while let last = head.last, last.isWhitespace { head.removeLast() }
        return head + "…"
    }
}

public struct ReplyTargets: Hashable, Sendable {
    public private(set) var byAgent: [String: ReplyRef] = [:]
    public private(set) var requests: [String: Int] = [:]

    public init() {}

    public func reply(for agentId: String) -> ReplyRef? {
        byAgent[agentId]
    }

    public func request(for agentId: String) -> Int? {
        requests[agentId]
    }

    @discardableResult
    public mutating func set(_ message: Message) -> Bool {
        guard let ref = ReplyRef.of(message) else { return false }
        byAgent[message.agentId] = ref
        requests[message.agentId, default: 0] += 1
        return true
    }

    public mutating func clear(agentId: String) {
        byAgent[agentId] = nil
    }

    public mutating func clearSent(_ items: [OutboxItem]) {
        for item in items {
            guard let sent = item.frame.replyTo, byAgent[item.agentId]?.id == sent else { continue }
            byAgent[item.agentId] = nil
        }
    }
}

public struct SeenOutbox: Hashable, Sendable {
    private var seen: Set<String> = []

    public init() {}

    public mutating func fresh(_ items: [OutboxItem]) -> [OutboxItem] {
        var fresh: [OutboxItem] = []
        for item in items where !seen.contains(item.clientId) {
            seen.insert(item.clientId)
            fresh.append(item)
        }
        let live = Set(items.map(\.clientId))
        seen.formIntersection(live)
        return fresh
    }
}

public struct ComposerDrafts: Hashable, Sendable {
    private var texts: [String: String] = [:]

    public init() {}

    public func text(for agentId: String) -> String {
        texts[agentId] ?? ""
    }

    public mutating func set(_ text: String, for agentId: String) {
        if text.isEmpty {
            texts[agentId] = nil
        } else {
            texts[agentId] = text
        }
    }
}

public enum ReturnKey {
    public static func typed(old: String, new: String) -> String? {
        let before: [Character] = Array(old)
        let after: [Character] = Array(new)
        guard after.count == before.count + 1 else { return nil }
        var index: Int = 0
        while index < before.count && before[index] == after[index] {
            index += 1
        }
        guard after[index] == "\n", Array(after[(index + 1)...]) == Array(before[index...]) else { return nil }
        return old
    }
}
