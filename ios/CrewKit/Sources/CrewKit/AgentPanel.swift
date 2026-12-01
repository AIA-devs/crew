import Foundation

public enum SubTone: String, Hashable, Sendable {
    case wait
    case run
    case idle
    case fail
    case warn
    case done
    case stopped
    case queued

    public var label: String {
        switch self {
        case .wait: return "needs you"
        case .run: return "working"
        case .idle: return "idle"
        case .fail: return "failed"
        case .warn: return "interrupted"
        case .done: return "done"
        case .stopped: return "stopped"
        case .queued: return "queued"
        }
    }

    public static func of(_ sub: SubView, waiting: Bool) -> SubTone {
        if sub.state == .done { return .done }
        if sub.state == .stopped { return .stopped }
        if sub.state == .queued { return .queued }
        if waiting { return .wait }
        guard let run = sub.runStatus, !run.isEmpty, run != "completed" else { return .idle }
        if run == "failed" { return .fail }
        if run == "interrupted" || run == "cancelled" || run == "rolled_back" { return .warn }
        return .run
    }
}

public struct SubRowModel: Hashable, Sendable, Identifiable {
    public var sub: SubView
    public var tone: SubTone
    public var activity: String
    public var meta: String
    public var link: URL?

    public var id: String { sub.id }
    public var title: String { sub.title }

    public init(sub: SubView, waiting: Bool, now: Date, calendar: Calendar) {
        let tone = SubTone.of(sub, waiting: waiting)
        self.sub = sub
        self.tone = tone
        if tone == .queued {
            self.activity = (sub.activity ?? "").isEmpty ? "Starts when a slot frees up" : (sub.activity ?? "")
            self.meta = tone.label
            self.link = nil
        } else {
            self.activity = (sub.activity ?? "").isEmpty ? tone.label : (sub.activity ?? "")
            let time = ChatDay.relativeShort(sub.activityAt, now: now, calendar: calendar)
            self.meta = time.isEmpty ? tone.label : "\(tone.label) · \(time)"
            self.link = AgentPanelModel.safeURL(sub.link)
        }
    }
}

public struct AgentPanelModel: Hashable, Sendable {
    public var agent: AgentView
    public var status: [String]
    public var active: [SubRowModel]
    public var finished: [SubRowModel]
    public var voice: VoiceView?
    public var modelLabel: String
    public var contextLabel: String
    public var link: URL?

    public static func safeURL(_ text: String?) -> URL? {
        guard let text, text.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        return URL(string: text)
    }

    public static func statusParts(_ agent: AgentView) -> [String] {
        var parts: [String] = []
        if agent.openQuestions > 0 {
            parts.append(agent.openQuestions == 1 ? "1 question" : "\(agent.openQuestions) questions")
        } else if agent.attention > 0 {
            parts.append("waiting for you")
        }
        let subs = agent.subagents.filter { $0.state == .active || $0.state == .queued }.count
        if subs > 0 {
            parts.append(subs == 1 ? "1 sub-agent" : "\(subs) sub-agents")
        }
        if parts.isEmpty {
            parts.append(statusLabel(agent.status))
        }
        return parts
    }

    public static func statusLabel(_ status: AgentStatus) -> String {
        switch status {
        case .idle: return "idle"
        case .working: return "working"
        case .waitingForYou: return "waiting for you"
        case .refreshing: return "refreshing memory"
        case .error: return "error"
        default: return status.rawValue
        }
    }

    public static func modelLabel(_ model: String) -> String {
        guard let match = model.range(of: #"claude-(\w+)-(\d+)-(\d+)"#, options: .regularExpression) else { return model }
        let parts = model[match].split(separator: "-").map(String.init)
        guard parts.count >= 4, let first = parts[1].first else { return model }
        return "\(first.uppercased())\(parts[1].dropFirst()) \(parts[2]).\(parts[3])"
    }

    public static func contextLabel(_ tokens: Int?) -> String {
        guard let tokens else { return "Context size not known yet" }
        if tokens >= 1000 { return "\(Int((Double(tokens) / 1000).rounded()))k tokens in context" }
        return "\(tokens) tokens in context"
    }

    public static func waitingSubs(agent: AgentView, messages: [Message]) -> Set<String> {
        let open = messages.filter { $0.kind == .question && $0.question?.isOpen == true }
        guard !open.isEmpty else { return [] }
        func norm(_ s: String?) -> String {
            (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased().replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        }
        var out: Set<String> = []
        for sub in agent.subagents where sub.state == .active {
            let hit = open.contains { message in
                if let topic = message.topic, let task = sub.task, !topic.isEmpty, topic == task { return true }
                let task = norm(message.question?.task)
                return !task.isEmpty && task == norm(sub.title)
            }
            if hit { out.insert(sub.id) }
        }
        return out
    }
}

extension CrewState {
    public func panel(agentId: String, now: Date, calendar: Calendar) -> AgentPanelModel? {
        guard let agent = agent(agentId) else { return nil }
        let waiting = AgentPanelModel.waitingSubs(agent: agent, messages: messages(for: agentId))
        let rank: (SubView) -> Int = { sub in waiting.contains(sub.id) ? 0 : (sub.state == .active ? 1 : 2) }
        let running = agent.subagents.enumerated()
            .filter { $0.element.state == .active || $0.element.state == .queued }
            .sorted { lhs, rhs in
                let a = rank(lhs.element)
                let b = rank(rhs.element)
                return a == b ? lhs.offset < rhs.offset : a < b
            }
            .map(\.element)
        let finished = agent.subagents.filter { $0.state != .active && $0.state != .queued }
        return AgentPanelModel(
            agent: agent,
            status: AgentPanelModel.statusParts(agent),
            active: running.map { SubRowModel(sub: $0, waiting: waiting.contains($0.id), now: now, calendar: calendar) },
            finished: finished.map { SubRowModel(sub: $0, waiting: false, now: now, calendar: calendar) },
            voice: voices.first { $0.id == agent.voiceId },
            modelLabel: AgentPanelModel.modelLabel(agent.model),
            contextLabel: AgentPanelModel.contextLabel(agent.contextTokens),
            link: AgentPanelModel.safeURL(agent.link)
        )
    }
}
