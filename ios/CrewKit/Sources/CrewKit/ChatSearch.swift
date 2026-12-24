import Foundation

public enum ChatMatch {
    public static func pattern(_ query: String) -> NSRegularExpression? {
        let words: [Substring] = query.precomposedStringWithCanonicalMapping.split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return nil }
        let parts: [String] = words.map { (word: Substring) -> String in
            word.map { (letter: Character) -> String in
                "еёЕЁ".contains(letter) ? "[её]" : NSRegularExpression.escapedPattern(for: String(letter))
            }.joined()
        }
        return try? NSRegularExpression(pattern: parts.joined(separator: "[ \\t\\p{Zs}]+"), options: [.caseInsensitive])
    }

    public static func ranges(_ pattern: NSRegularExpression, in text: String) -> [NSRange] {
        pattern.matches(in: text, options: [], range: NSRange(location: 0, length: (text as NSString).length)).map(\.range).filter { $0.length > 0 }
    }

    public static func same(_ a: String, _ b: String) -> Bool {
        a.split(whereSeparator: \.isWhitespace) == b.split(whereSeparator: \.isWhitespace)
    }
}

public enum ChatHistorySide: Hashable, Sendable {
    case older
    case newer
}

public struct ChatHistoryPage: Hashable, Sendable, Decodable {
    public var messages: [Message]
    public var older: Bool
    public var newer: Bool

    private enum CodingKeys: String, CodingKey {
        case messages, older, newer
    }

    public init(messages: [Message], older: Bool, newer: Bool) {
        self.messages = messages
        self.older = older
        self.newer = newer
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messages = try c.decode([Lossy<Message>].self, forKey: .messages).compactMap(\.value)
        older = try c.decode(Bool.self, forKey: .older)
        newer = try c.decode(Bool.self, forKey: .newer)
    }
}

public struct ChatHistory: Hashable, Sendable {
    public private(set) var messages: [Message]
    public private(set) var older: Bool
    public private(set) var newer: Bool

    public init(_ page: ChatHistoryPage) {
        messages = ChatHistory.union(page.messages, [])
        older = page.older
        newer = page.newer
    }

    public func contains(_ id: Int) -> Bool {
        messages.contains { $0.id == id }
    }

    public mutating func add(_ page: ChatHistoryPage, _ side: ChatHistorySide) {
        messages = ChatHistory.union(messages, page.messages)
        switch side {
        case .older: older = page.older
        case .newer: newer = page.newer
        }
    }

    public func joined(_ page: ChatHistoryPage) -> ChatHistory {
        let next: ChatHistory = ChatHistory(page)
        guard let first = messages.first?.id, let last = messages.last?.id, let from = next.messages.first?.id, let to = next.messages.last?.id, from <= last, to >= first else { return next }
        var all: ChatHistory = self
        all.messages = ChatHistory.union(messages, next.messages)
        if from <= first { all.older = page.older }
        if to >= last { all.newer = page.newer }
        return all
    }

    public func reaches(_ start: Int?) -> Bool {
        guard newer, let last = messages.last else { return !newer }
        return start.map { last.id >= $0 } ?? false
    }

    public func together(with live: [Message], from start: Int?) -> ChatHistoryView {
        ChatHistoryView(
            messages: ChatHistory.union(messages, live),
            olderBefore: older ? messages.first?.id : nil,
            newerAfter: reaches(start) ? nil : messages.last?.id
        )
    }

    private static func union(_ held: [Message], _ fresh: [Message]) -> [Message] {
        var byId: [Int: Message] = [:]
        for message in held { byId[message.id] = message }
        for message in fresh { byId[message.id] = message }
        return byId.values.sorted { $0.id < $1.id }
    }
}

public struct ChatHistoryView: Hashable, Sendable {
    public var messages: [Message]
    public var olderBefore: Int?
    public var newerAfter: Int?

    public init(messages: [Message], olderBefore: Int? = nil, newerAfter: Int? = nil) {
        self.messages = messages
        self.olderBefore = olderBefore
        self.newerAfter = newerAfter
    }

    public func gaps(in items: [TimelineItem]) -> [ChatHistorySide: Int] {
        var gaps: [ChatHistorySide: Int] = [:]
        if let olderBefore {
            gaps[.older] = ChatHistoryView.start(in: items) { $0 >= olderBefore }
        }
        if let newerAfter {
            gaps[.newer] = ChatHistoryView.start(in: items) { $0 > newerAfter }
        }
        return gaps
    }

    private static func start(in items: [TimelineItem], _ wanted: (Int) -> Bool) -> Int {
        let index: Int = items.firstIndex { (item: TimelineItem) -> Bool in
            switch item {
            case .message(let message): return wanted(message.id)
            case .pending, .typing: return true
            case .day: return false
            }
        } ?? items.count
        if index > 0, case .day = items[index - 1] { return index - 1 }
        return index
    }
}

public enum ChatSearchFailure: Hashable, Sendable {
    case unsupported
    case offline
    case server(String)

    public var text: String {
        switch self {
        case .unsupported: return "This server can’t search yet"
        case .offline: return "No connection"
        case .server(let text): return text
        }
    }
}

public enum ChatSearchReply<Value: Sendable>: Sendable {
    case value(Value)
    case failed(ChatSearchFailure)

    private struct Refusal: Decodable {
        var error: String?
    }

    public static func read(_ data: Data, status: Int, _ decode: (Data) throws -> Value) -> ChatSearchReply<Value> {
        if status == 404 { return .failed(.unsupported) }
        if status == 200, let value = try? decode(data) { return .value(value) }
        let refusal: String? = (try? JSONDecoder().decode(Refusal.self, from: data))?.error
        return .failed(.server(status == 200 ? "The answer wasn’t understood" : refusal ?? "The search failed"))
    }
}

public enum ChatSearchEndpoint {
    private struct Found: Decodable {
        var ids: [Int]
    }

    public static func search(socket: URL, agentId: String, query: String) -> URL? {
        url(socket, "search?agent=\(FileEndpoint.encodeComponent(agentId))&q=\(FileEndpoint.encodeComponent(query))")
    }

    public static func around(socket: URL, agentId: String, id: Int) -> URL? {
        url(socket, "messages?agent=\(FileEndpoint.encodeComponent(agentId))&around=\(id)")
    }

    public static func beside(socket: URL, agentId: String, side: ChatHistorySide, id: Int) -> URL? {
        url(socket, "messages?agent=\(FileEndpoint.encodeComponent(agentId))&\(side == .older ? "before" : "after")=\(id)")
    }

    public static func found(_ data: Data, status: Int) -> ChatSearchReply<[Int]> {
        ChatSearchReply.read(data, status: status) { try JSONDecoder().decode(Found.self, from: $0).ids.sorted() }
    }

    public static func page(_ data: Data, status: Int) -> ChatSearchReply<ChatHistoryPage> {
        ChatSearchReply.read(data, status: status) { try JSONDecoder().decode(ChatHistoryPage.self, from: $0) }
    }

    private static func url(_ socket: URL, _ rest: String) -> URL? {
        FileEndpoint.httpBase(socket: socket).flatMap { URL(string: "\($0.absoluteString)/api/chat/\(rest)") }
    }
}

public struct ChatSearch: Hashable, Sendable {
    public enum Phase: Hashable, Sendable {
        case empty
        case searching
        case found
        case failed(ChatSearchFailure)
    }

    public static let longest: Int = 300

    public private(set) var query: String = ""
    public private(set) var phase: Phase = .empty
    public private(set) var matches: [Int] = []
    public private(set) var current: Int?
    public private(set) var serial: Int = 0
    private var from: Int?

    public init() {}

    public var canStep: Bool { phase == .found && !matches.isEmpty }

    public var position: Int? {
        guard let current, let index = matches.firstIndex(of: current) else { return nil }
        return matches.count - index
    }

    public var label: String? {
        switch phase {
        case .empty, .searching: return nil
        case .failed(let failure): return failure.text
        case .found:
            guard let position else { return "No matches" }
            return "\(position) of \(matches.count)"
        }
    }

    public mutating func type(_ text: String) -> Bool {
        let next: String = String(text.prefix(ChatSearch.longest))
        guard !ChatMatch.same(next, query) else { return false }
        let related: Bool = !query.isEmpty && (next.hasPrefix(query) || query.hasPrefix(next))
        if !related { from = nil }
        query = next
        serial += 1
        matches = []
        current = nil
        guard ChatMatch.pattern(next) != nil else {
            query = ""
            from = nil
            phase = .empty
            return true
        }
        phase = .searching
        return true
    }

    public mutating func again() {
        guard phase != .empty else { return }
        serial += 1
        phase = .searching
    }

    @discardableResult
    public mutating func take(_ reply: ChatSearchReply<[Int]>, serial: Int) -> Bool {
        guard serial == self.serial, phase == .searching else { return false }
        switch reply {
        case .failed(let failure):
            matches = []
            current = nil
            phase = .failed(failure)
        case .value(let ids):
            matches = ids
            phase = .found
            current = from.flatMap { (id: Int) -> Int? in ids.last { $0 <= id } ?? ids.first } ?? ids.last
        }
        return true
    }

    @discardableResult
    public mutating func step(_ side: ChatHistorySide) -> Int? {
        guard canStep else { return nil }
        let index: Int = current.flatMap { matches.firstIndex(of: $0) } ?? 0
        let count: Int = matches.count
        let next: Int = matches[(index + (side == .older ? count - 1 : 1)) % count]
        current = next
        from = next
        return next
    }
}
