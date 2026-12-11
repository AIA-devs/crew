import Foundation

public enum UnreadRule {
    public static func counts(_ message: Message) -> Bool {
        message.role == .agent && !message.isCallText
    }

    public static func firstUnread(_ messages: [Message], after readId: Int?) -> Int? {
        guard let readId else { return nil }
        return messages.first { $0.id > readId && counts($0) }?.id
    }
}

public struct UnreadMark: Hashable, Sendable {
    public var unread: Int
    public var readMessageId: Int?

    public init(unread: Int, readMessageId: Int?) {
        self.unread = unread
        self.readMessageId = readMessageId
    }

    public init(agent: AgentView?) {
        self.init(unread: agent?.unread ?? 0, readMessageId: agent?.readMessageId)
    }
}

public struct UnreadDivider: Hashable, Sendable {
    public static let itemId: String = "unread"

    public private(set) var messageId: Int?

    public init() {
        messageId = nil
    }

    public init(mark: UnreadMark, messages: [Message]) {
        messageId = mark.unread > 0 ? UnreadRule.firstUnread(messages, after: mark.readMessageId) : nil
    }

    @discardableResult
    public mutating func regained(agent: AgentView?, messages: [Message]) -> Bool {
        guard let agent, agent.unread > 0, let id = UnreadRule.firstUnread(messages, after: agent.readMessageId), id != messageId else { return false }
        messageId = id
        return true
    }

    public func isBefore(_ message: Message) -> Bool {
        guard let messageId else { return false }
        return message.id == messageId
    }
}

public enum BubbleSide: String, Hashable, Sendable {
    case mine
    case theirs
}

public struct BubbleLayout: Hashable, Sendable {
    public var side: BubbleSide?
    public var groupStart: Bool
    public var tail: Bool

    public init(side: BubbleSide?, groupStart: Bool, tail: Bool) {
        self.side = side
        self.groupStart = groupStart
        self.tail = tail
    }
}

extension TimelineItem {
    public var bubbleSide: BubbleSide? {
        switch self {
        case .message(let message):
            switch message.kind {
            case .question, .call, .notice, .secret:
                return nil
            case .text where message.isCallText:
                return nil
            default:
                if message.role == .andrei { return .mine }
                if message.role == .agent { return .theirs }
                return nil
            }
        case .pending:
            return .mine
        case .typing:
            return .theirs
        case .day:
            return nil
        }
    }
}

public enum BubbleWidth {
    public static let share: Double = 0.5
    public static let floor: Double = 400
    public static let besideFloor: Double = 280
    public static let card: Double = 640
    public static let cardFloor: Double = 300

    public static func cap(chatWidth: Double, gutter: Double, sideInset: Double) -> Double? {
        guard chatWidth > 0 else { return nil }
        let room: Double = max(0, chatWidth - 2 * gutter - sideInset)
        return min(room, max(chatWidth * share, min(room, floor)))
    }

    public static func cap(chatWidth: Double, gutter: Double, sideInset: Double, beside page: Double) -> Double? {
        guard let wide = cap(chatWidth: chatWidth, gutter: gutter, sideInset: sideInset) else { return nil }
        let room: Double = chatWidth - page - 2 * gutter - sideInset
        return min(wide, max(room, besideFloor))
    }

    public static func card(chatWidth: Double, sideInset: Double, beside page: Double) -> Double? {
        guard chatWidth > 0 else { return nil }
        let room: Double = chatWidth - 2 * sideInset
        return min(card, max(0, room), max(room - page, cardFloor))
    }
}

public enum FilePaneWidth {
    public static let paneFloor: Double = 360
    public static let chatFloor: Double = 360
    public static let chatMinimum: Double = 300

    public static func pane(stored: Double, detail: Double) -> Double {
        let wanted: Double = stored > 0 ? stored : (detail / 2).rounded()
        guard detail > 0 else { return max(wanted, paneFloor) }
        let upper: Double = detail - chatFloor
        if upper >= paneFloor {
            return min(max(wanted, paneFloor), upper)
        }
        return max(0, min(paneFloor, detail - chatMinimum))
    }
}

public enum ComposerLayout {
    public static let maxLines: Double = 6

    public static func height(content: Double, lineHeight: Double, maxLines: Double = ComposerLayout.maxLines) -> Double {
        let line: Double = lineHeight.rounded(.up)
        let limit: Double = (lineHeight * maxLines).rounded(.up)
        return min(max(content.rounded(.up), line), limit)
    }

    public static func offset(current: Double, content: Double, visible: Double, caret: ClosedRange<Double>? = nil) -> Double {
        let end: Double = max(0, content - visible)
        var next: Double = min(max(current, 0), end)
        if let caret {
            if caret.upperBound > next + visible {
                next = caret.upperBound - visible
            }
            if caret.lowerBound < next {
                next = caret.lowerBound
            }
            next = min(max(next, 0), end)
        }
        return next
    }
}

public enum InterfaceZoom {
    public static let key: String = "crew.mac.zoom"
    public static let levels: [Double] = [0.85, 0.92, 1, 1.08, 1.15, 1.23, 1.3, 1.4, 1.5, 1.65, 1.8, 2]
    public static let standard: Double = 1.15

    public static func level(_ stored: Double) -> Double {
        guard stored.isFinite, stored > 0 else { return standard }
        return levels.min(by: { abs($0 - stored) < abs($1 - stored) }) ?? standard
    }

    public static func step(_ stored: Double, by offset: Int) -> Double {
        let current: Double = level(stored)
        let index: Int = levels.firstIndex(of: current) ?? 0
        return levels[min(max(index + offset, 0), levels.count - 1)]
    }

    public static func canStep(_ stored: Double, by offset: Int) -> Bool {
        step(stored, by: offset) != level(stored)
    }

    public static func minimumWindow(base: (width: Double, height: Double), zoom: Double, screen: (width: Double, height: Double)) -> (width: Double, height: Double) {
        let factor: Double = level(zoom)
        func side(_ wanted: Double, _ room: Double) -> Double {
            let scaled: Double = (wanted * factor).rounded()
            guard room > 0 else { return scaled }
            return max(min(scaled, (room * 0.9).rounded()), min(wanted, room))
        }
        return (side(base.width, screen.width), side(base.height, screen.height))
    }
}

public struct PhotoFrame: Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public enum PhotoLayout {
    public static let floor: Double = 300
    public static let maxHeight: Double = 340
    public static let tileHeight: Double = 170
    public static let gap: Double = 3

    public static func bubbleWidth(content: Double, limit: Double) -> Double {
        min(limit, max(floor, content))
    }

    public static func frames(count: Int, ratio: Double?, width: Double) -> [PhotoFrame] {
        guard count > 0, width > 0 else { return [] }
        if count == 1 {
            let aspect: Double = max(ratio ?? 1, 0.01)
            return [PhotoFrame(x: 0, y: 0, width: width, height: min(maxHeight, (width / aspect).rounded()))]
        }
        let side: Double = ((width - gap) / 2).rounded(.down)
        let height: Double = min(side, tileHeight)
        var frames: [PhotoFrame] = []
        for index in 0..<count {
            let row: Double = Double(index / 2)
            let y: Double = row * (height + gap)
            if index == count - 1 && count % 2 == 1 {
                frames.append(PhotoFrame(x: 0, y: y, width: width, height: height))
            } else {
                frames.append(PhotoFrame(x: Double(index % 2) * (side + gap), y: y, width: side, height: height))
            }
        }
        return frames
    }

    public static func height(count: Int, ratio: Double?, width: Double) -> Double {
        frames(count: count, ratio: ratio, width: width).map { $0.y + $0.height }.max() ?? 0
    }
}

public enum ChatTail {
    public static let rows: Int = 24

    public static func start(count: Int) -> Int {
        max(0, (count - rows) / rows * rows)
    }

    public static func pages(before tail: Int) -> [Range<Int>] {
        stride(from: 0, to: tail, by: rows).map { $0..<min($0 + rows, tail) }
    }

    public static func pageStart(_ index: Int) -> Int {
        index / rows * rows
    }
}

public enum BubbleGrouping {
    public static func layout(_ items: [TimelineItem], breaks: Set<String> = []) -> [String: BubbleLayout] {
        let sides = items.map(\.bubbleSide)
        var result: [String: BubbleLayout] = [:]
        for (index, item) in items.enumerated() {
            guard let side = sides[index] else {
                result[item.id] = BubbleLayout(side: nil, groupStart: true, tail: false)
                continue
            }
            let joinsPrevious = index > 0 && sides[index - 1] == side && !breaks.contains(item.id)
            let joinsNext = index + 1 < items.count && sides[index + 1] == side && !breaks.contains(items[index + 1].id)
            result[item.id] = BubbleLayout(side: side, groupStart: !joinsPrevious, tail: !joinsNext)
        }
        return result
    }
}

public struct SecretCard: Hashable, Sendable {
    public enum Status: String, Hashable, Sendable {
        case pending
        case saved
        case declined
        case cancelled
    }

    public var requestId: String
    public var label: String
    public var reason: String
    public var url: String?
    public var placeholder: String?
    public var delivery: String
    public var status: Status
    public var answeredAt: String?
    public var fromKind: String
    public var fromTitle: String?
    public var link: String?
    public var text: String

    public var isPending: Bool { status == .pending }

    public var title: String {
        let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Secret" : trimmed
    }

    public var fromLine: String? {
        guard fromKind != "agent" else { return nil }
        let who = fromKind == "linked" ? "Linked thread" : "Sub-agent"
        guard let fromTitle else { return who }
        return who + " · " + fromTitle
    }

    public var placeholderText: String {
        let trimmed = (placeholder ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Paste the secret" : trimmed
    }

    public var host: String? {
        guard let url, let host = URL(string: url)?.host, !host.isEmpty else { return nil }
        return host
    }

    public var summary: String {
        guard isPending else { return title + " · " + statusText }
        let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Needs a secret" : "Needs a secret: " + trimmed
    }

    public static func canSave(_ value: String) -> Bool {
        !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public var deliveryText: String {
        delivery == "file" ? "Kept out of chat, in a private file this agent’s commands can read for 24 hours" : "Stored securely, never shown to the agent"
    }

    public var statusText: String {
        switch status {
        case .pending: return "Waiting for the secret"
        case .saved: return "Saved securely and kept private"
        case .declined: return "Declined"
        case .cancelled: return "Request ended"
        }
    }

    static func webURL(_ text: String?) -> String? {
        guard let text, let url = URL(string: text), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        guard let host = url.host, !host.isEmpty else { return nil }
        return text
    }
}

extension Message {
    public var secret: SecretCard? {
        guard kind == .secret else { return nil }
        let from = body["from"]
        let fromKind = from?["kind"]?.stringValue ?? "agent"
        let title = from?["title"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return SecretCard(
            requestId: body["requestId"]?.stringValue ?? "",
            label: body["label"]?.stringValue ?? "",
            reason: body["reason"]?.stringValue ?? "",
            url: SecretCard.webURL(body["url"]?.stringValue),
            placeholder: body["placeholder"]?.stringValue,
            delivery: body["delivery"]?.stringValue ?? "ref",
            status: SecretCard.Status(rawValue: body["status"]?.stringValue ?? "") ?? .pending,
            answeredAt: body["answeredAt"]?.stringValue,
            fromKind: fromKind,
            fromTitle: fromKind != "agent" && !title.isEmpty ? title : nil,
            link: body["link"]?.stringValue,
            text: body["text"]?.stringValue ?? ""
        )
    }
}

extension CrewState {
    public func backCount(excluding agentId: String) -> Int {
        agents.reduce(0) { sum, agent in
            guard agent.id != agentId else { return sum }
            return sum + (agent.attention > 0 ? agent.attention : agent.unread)
        }
    }

    public func typingActivity(agentId: String) -> ActivityKind? {
        guard let agent = agent(agentId), agent.status == .working else { return nil }
        return agent.activity?.kind
    }

    public func typingLabel(agentId: String) -> String? {
        typingActivity(agentId: agentId)?.label
    }
}
