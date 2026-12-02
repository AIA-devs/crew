import Foundation

public enum StatusDot: String, Hashable, Sendable {
    case wait
    case work
    case call
    case quiet
    case refresh
    case error
}

public struct AgentRow: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var initials: String
    public var dot: StatusDot
    public var preview: String
    public var time: Date?
    public var counter: Int
    public var counterIsAttention: Bool
    public var ringing: Bool = false
    public var callStartedAt: Date? = nil
    public var previewIsVoice: Bool = false
    public var pinned: Bool = false
    public var status: AgentStatusLine = AgentStatusLine(tone: .quiet, text: "Idle")
    public var agendaCount: Int = 0
}

public enum ChatItem: Hashable, Sendable, Identifiable {
    case message(Message)
    case pending(OutboxItem)

    public var id: String {
        switch self {
        case .message(let message): return "m\(message.id)"
        case .pending(let item): return "p\(item.clientId)"
        }
    }
}

public enum Initials {
    public static func of(_ name: String) -> String {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { return "?" }
        let separators = CharacterSet(charactersIn: " \t\n-_·.")
        let words = clean.components(separatedBy: separators).filter { !$0.isEmpty }
        if words.count > 1, let first = words[0].first, let second = words[1].first {
            return (String(first) + String(second)).uppercased()
        }
        let word = words.first ?? clean
        if word.count <= 3 && word == word.uppercased() { return word }
        if word == word.uppercased() { return String(word.prefix(2)) }
        let capitals = word.filter { $0.isUppercase }
        if capitals.count >= 2 { return String(capitals.prefix(2)) }
        let head = word.prefix(1).uppercased()
        let tail = word.dropFirst().prefix(1).lowercased()
        return head + tail
    }
}

extension CrewState {
    public func activeCall(agentId: String) -> CallView? {
        calls.values.first { $0.agentId == agentId && ($0.status == .active || $0.status == .ringing) }
    }

    public func dot(for agent: AgentView) -> StatusDot {
        if activeCall(agentId: agent.id) != nil { return .call }
        switch agent.status {
        case .waitingForYou: return .wait
        case .working: return .work
        case .error: return .error
        case .refreshing: return .refresh
        default: return .quiet
        }
    }

    public func agentRows() -> [AgentRow] {
        agents.map { agent in
            let list = messages(for: agent.id)
            let openQuestion = list.last { ($0.kind == .question && $0.question?.isOpen == true) || $0.secret?.isPending == true }
            let last = list.last { !$0.isCallText }
            let shown = openQuestion ?? last
            let call = activeCall(agentId: agent.id)
            let preview = CrewState.preview(of: shown, agentName: agent.name, call: call)
            return AgentRow(
                id: agent.id,
                name: agent.name,
                initials: Initials.of(agent.name),
                dot: dot(for: agent),
                preview: preview,
                time: (last ?? shown)?.createdDate,
                counter: agent.attention > 0 ? agent.attention : agent.unread,
                counterIsAttention: agent.attention > 0,
                ringing: call?.status == .ringing,
                callStartedAt: call?.status == .active ? CrewDate.parse(call?.startedAt ?? "") : nil,
                previewIsVoice: call == nil && shown?.role == .andrei && shown?.isVoice == true,
                pinned: agent.isPinned,
                status: AgentStatusLine.of(agent, call: call),
                agendaCount: agent.agenda.count
            )
        }
    }

    public static func preview(of message: Message?, agentName: String, call: CallView? = nil) -> String {
        if let call, call.status == .ringing {
            let reason = call.reason ?? ""
            return reason.isEmpty ? "is calling you" : reason
        }
        if let call, call.status == .active { return "In a call" }
        guard let message else { return "" }
        switch message.kind {
        case .question:
            return PlainText.from(markdown: message.question?.question ?? "")
        case .call:
            return callTitle(message.call)
        case .secret:
            return message.secret?.summary ?? ""
        case .recap where message.recap != nil:
            return message.recap?.summary ?? ""
        case .notice:
            return message.text ?? ""
        default:
            if message.role == .system { return message.text ?? "" }
            let text = PlainText.from(markdown: message.text ?? "")
            if message.role == .andrei {
                return message.via == "voice" ? "You: voice message" : "You: \(text)"
            }
            return text.isEmpty ? agentName : text
        }
    }

    public static func callTitle(_ call: CallView?) -> String {
        guard let call else { return "Call" }
        if call.status == .missed { return "Missed call" }
        if call.status == .declined { return "Declined call" }
        if call.status == .ringing { return "Ringing…" }
        if call.status == .active { return "Call in progress" }
        return call.direction == .incoming ? "Outgoing call" : "Incoming call"
    }

    public func chatItems(agentId: String, outbox: [OutboxItem]) -> [ChatItem] {
        var items: [ChatItem] = messages(for: agentId).filter { !$0.isCallText }.map { ChatItem.message($0) }
        for item in outbox where item.agentId == agentId && (item.kind == .text || item.kind == .voice) {
            items.append(.pending(item))
        }
        return items
    }
}
